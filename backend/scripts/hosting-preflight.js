#!/usr/bin/env node
/**
 * Real network preflight for the hosting requirements. Every line is PASS, FAIL or SKIPPED;
 * SKIPPED means "not configured / not testable from here" and is never counted as success.
 * Nothing is mocked: each check opens real connections. Run it FROM the production server
 * for port-25 checks (an ISP/cloud may block port 25 from other networks).
 *
 *   PREFLIGHT_HTTPS_HOSTS   comma list, e.g. app.example.com            (HTTPS + renewal window)
 *   PREFLIGHT_DNS_ZONE      hosted zone, e.g. hosted.example.com        (authoritative DNS)
 *   PREFLIGHT_DNS_SERVER    public IP of the authoritative DNS server
 *   PREFLIGHT_MAIL_HOST     host that receives mail on port 25 (own MTA only; skip if a
 *                           provider such as Postmark/Cloudflare receives DMARC mail)
 *   PREFLIGHT_OUTBOUND_MX   MX host for the outbound test (default gmail-smtp-in.l.google.com)
 *
 * Exit code 1 if any check FAILs. Open-relay probe sends MAIL/RCPT only, never DATA.
 */
const tls = require('node:tls');
const net = require('node:net');
const https = require('node:https');
const http = require('node:http');
const dns = require('node:dns');

const results = [];
const record = (status, name, detail = '') => {
  results.push(status);
  console.log(`${status.padEnd(7)} ${name}${detail ? ' - ' + detail : ''}`);
};

function checkCert(host) {
  return new Promise((resolve) => {
    const socket = tls.connect({ host, port: 443, servername: host, timeout: 10000 }, () => {
      const cert = socket.getPeerCertificate();
      const days = Math.floor((new Date(cert.valid_to).getTime() - Date.now()) / 86400000);
      if (!socket.authorized) record('FAIL', `HTTPS ${host}`, `untrusted certificate: ${socket.authorizationError}`);
      else if (days < 14) record('FAIL', `HTTPS ${host}`, `certificate expires in ${days} days: auto-renewal is not working`);
      else record('PASS', `HTTPS ${host}`, `trusted, issuer ${cert.issuer && cert.issuer.O}, ${days} days left`);
      socket.end();
      resolve();
    });
    socket.on('error', (e) => { record('FAIL', `HTTPS ${host}`, e.message); resolve(); });
    socket.on('timeout', () => { socket.destroy(); record('FAIL', `HTTPS ${host}`, 'timeout'); resolve(); });
  });
}

function head(url, mod) {
  return new Promise((resolve) => {
    const req = mod.request(url, { method: 'HEAD', timeout: 10000 }, (res) => { res.resume(); resolve(res); });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.end();
  });
}

async function checkHttps(host) {
  await checkCert(host);
  const plain = await head(`http://${host}/`, http);
  const loc = plain && plain.headers.location;
  if (!plain) record('FAIL', `HTTP->HTTPS ${host}`, 'port 80 not reachable (needed for redirects and ACME)');
  else if (plain.statusCode >= 300 && plain.statusCode < 400 && String(loc).startsWith('https://')) record('PASS', `HTTP->HTTPS ${host}`, `redirects to ${loc}`);
  else record('FAIL', `HTTP->HTTPS ${host}`, `HTTP ${plain.statusCode}, no HTTPS redirect`);
  const secure = await head(`https://${host}/`, https);
  if (secure && secure.headers['strict-transport-security']) record('PASS', `HSTS ${host}`);
  else record('FAIL', `HSTS ${host}`, secure ? 'header missing' : 'HTTPS request failed');
}

function resolverFor(ip) {
  const r = new dns.promises.Resolver({ timeout: 4000, tries: 1 });
  r.setServers([ip]);
  return r;
}

async function checkDns(zone, server) {
  try {
    const ns = await dns.promises.resolveNs(zone);
    record(ns.length ? 'PASS' : 'FAIL', `NS delegation ${zone}`, ns.length ? ns.join(', ') : 'no NS records published at the parent: delegate the zone first');
  } catch (e) { record('FAIL', `NS delegation ${zone}`, e.code || e.message); }
  const r = resolverFor(server);
  try {
    const soa = await r.resolveSoa(zone);
    record('PASS', `Authoritative SOA ${zone} via ${server} (UDP)`, `serial ${soa.serial}`);
  } catch (e) { record('FAIL', `Authoritative SOA ${zone} via ${server} (UDP)`, e.code || e.message); }
  await new Promise((resolve) => {
    const s = net.connect({ host: server, port: 53, timeout: 5000 }, () => { record('PASS', `DNS over TCP ${server}:53`, 'accepts connections (required for large answers)'); s.end(); resolve(); });
    s.on('error', (e) => { record('FAIL', `DNS over TCP ${server}:53`, e.code || e.message); resolve(); });
    s.on('timeout', () => { s.destroy(); record('FAIL', `DNS over TCP ${server}:53`, 'timeout'); resolve(); });
  });
  try {
    const a = await r.resolve4('www.google.com');
    record('FAIL', 'Open resolver check', `server answered a recursive query for www.google.com (a name this server must not know) (${a[0]}): disable recursion`);
  } catch (e) {
    // A refusal, empty answer or silence (no recursive answer) counts; anything else is inconclusive, not a PASS.
    if (['EREFUSED', 'ENODATA', 'ENOTFOUND', 'ESERVFAIL', 'ETIMEOUT'].includes(e.code)) {
      record('PASS', 'Open resolver check', `refuses recursion (${e.code})`);
    } else {
      record('FAIL', 'Open resolver check', `inconclusive (${e.code || e.message}): could not confirm recursion is refused`);
    }
  }
}

function smtpDialog(host, lines, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const out = [];
    let buf = '';
    let step = -1;
    const socket = net.connect({ host, port: 25, timeout: timeoutMs });
    const done = (err) => { socket.destroy(); resolve({ out, err }); };
    socket.on('timeout', () => done('timeout'));
    socket.on('error', (e) => done(e.code || e.message));
    socket.on('data', (d) => {
      buf += d.toString();
      if (!/\r?\n$/.test(buf) || /^\d{3}-/m.test(buf.trimEnd().split(/\r?\n/).pop())) return;
      out.push(buf.trim());
      buf = '';
      step += 1;
      if (step >= lines.length) { socket.write('QUIT\r\n'); return done(); }
      socket.write(lines[step] + '\r\n');
    });
  });
}

async function checkOutbound25(mx) {
  const { out, err } = await smtpDialog(mx, ['EHLO preflight.invalid']);
  if (err) record('FAIL', `Outbound port 25 -> ${mx}`, `${err}: this network/provider blocks outbound SMTP`);
  else if (/^220/.test(out[0] || '')) record('PASS', `Outbound port 25 -> ${mx}`, 'banner received');
  else record('FAIL', `Outbound port 25 -> ${mx}`, `unexpected reply: ${(out[0] || '').slice(0, 60)}`);
}

async function checkInbound25(host) {
  const { out, err } = await smtpDialog(host, ['EHLO preflight.invalid', 'MAIL FROM:<probe@preflight.invalid>', 'RCPT TO:<relay-test@example.org>']);
  if (err) return record('FAIL', `Inbound port 25 ${host}`, err);
  record(/^220/.test(out[0] || '') ? 'PASS' : 'FAIL', `Inbound port 25 ${host}`, 'banner ' + (out[0] || '').slice(0, 40));
  record(/STARTTLS/i.test(out[1] || '') ? 'PASS' : 'FAIL', `Inbound STARTTLS ${host}`, 'server must offer encryption for report delivery');
  const rcpt = out[3] || '';
  if (/^2/.test(rcpt)) record('FAIL', `Open relay check ${host}`, 'accepted RCPT to an external domain: OPEN RELAY');
  else record('PASS', `Open relay check ${host}`, `external recipient refused (${rcpt.slice(0, 40)})`);
}

(async () => {
  const env = process.env;
  const hosts = (env.PREFLIGHT_HTTPS_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean);
  if (hosts.length === 0) record('SKIPPED', 'HTTPS checks', 'PREFLIGHT_HTTPS_HOSTS not set');
  for (const h of hosts) await checkHttps(h);
  if (env.PREFLIGHT_DNS_ZONE && env.PREFLIGHT_DNS_SERVER) await checkDns(env.PREFLIGHT_DNS_ZONE, env.PREFLIGHT_DNS_SERVER);
  else record('SKIPPED', 'Authoritative DNS checks', 'PREFLIGHT_DNS_ZONE / PREFLIGHT_DNS_SERVER not set');
  await checkOutbound25(env.PREFLIGHT_OUTBOUND_MX || 'gmail-smtp-in.l.google.com');
  if (env.PREFLIGHT_MAIL_HOST) await checkInbound25(env.PREFLIGHT_MAIL_HOST);
  else record('SKIPPED', 'Inbound port 25 / open relay checks', 'PREFLIGHT_MAIL_HOST not set');
  const failed = results.filter((r) => r === 'FAIL').length;
  console.log(`\n${results.filter((r) => r === 'PASS').length} passed, ${failed} failed, ${results.filter((r) => r === 'SKIPPED').length} skipped`);
  process.exit(failed ? 1 : 0);
})();
