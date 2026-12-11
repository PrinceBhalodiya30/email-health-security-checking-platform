#!/usr/bin/env node
/**
 * End-to-end check of raw-MIME DMARC intake against a RUNNING isolated stack
 * (API + worker + PostgreSQL + Redis). Simulates what the Cloudflare Email
 * Worker does (multipart POST with shared-secret + envelope headers).
 * This is LOCAL verification, not proof of real internet delivery.
 *
 *   API_BASE=http://127.0.0.1:3100 INBOUND_SECRET=... INBOUND_DOMAIN=dmarc-in.test node scripts/dmarc-inbound-e2e.js
 *
 * Starts its own loopback SMTP sink on :2525 to read the magic-link login code,
 * so start the API with SMTP_HOST=127.0.0.1 SMTP_PORT=2525 (never a real relay).
 */
const net = require('node:net');
const zlib = require('node:zlib');
const { buildDmarcEml } = require('./generate-dmarc-eml.js');

const BASE = process.env.API_BASE || 'http://127.0.0.1:3100';
const SECRET = process.env.INBOUND_SECRET;
const INBOUND_DOMAIN = process.env.INBOUND_DOMAIN;
if (!SECRET || !INBOUND_DOMAIN) throw new Error('INBOUND_SECRET and INBOUND_DOMAIN are required');
const stamp = Date.now();
const DOMAIN = `dmarc-inbound-${stamp}.example.com`;
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- minimal loopback SMTP sink (captures raw DATA in memory) ---
const mails = [];
const sink = net.createServer((sock) => {
  let data = '', inData = false;
  sock.write('220 sink ESMTP\r\n');
  sock.on('data', (chunk) => {
    data += chunk.toString('latin1');
    for (;;) {
      if (inData) {
        const i = data.indexOf('\r\n.\r\n');
        if (i < 0) return;
        mails.push(data.slice(0, i));
        data = data.slice(i + 5); inData = false; sock.write('250 queued\r\n'); continue;
      }
      const i = data.indexOf('\r\n');
      if (i < 0) return;
      const line = data.slice(0, i); data = data.slice(i + 2);
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 sink\r\n');
      else if (cmd === 'DATA') { inData = true; sock.write('354 go\r\n'); }
      else if (cmd === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
      else sock.write('250 ok\r\n');
    }
  });
  sock.on('error', () => {});
});

function parseCookies(list) {
  const jar = {};
  for (const l of list) { const [p] = l.split(';'); const i = p.indexOf('='); if (i > 0) jar[p.slice(0, i).trim()] = p.slice(i + 1).trim(); }
  return jar;
}
async function login(email) {
  const before = mails.length;
  const r = await fetch(`${BASE}/api/auth/magic-link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
  if (r.status !== 202) throw new Error(`magic-link ${r.status}`);
  for (let i = 0; i < 40 && mails.length === before; i++) await sleep(250);
  if (mails.length === before) throw new Error('no login mail reached the sink (is the API using SMTP 127.0.0.1:2525?)');
  const text = mails[mails.length - 1].replace(/=\r\n/g, '').replace(/=3D/g, '=').replace(/\r\n/g, '\n');
  const otp = text.match(/one-time code:\s*(\d{6})/i)?.[1];
  const tok = text.match(/[?&]token=([A-Za-z0-9_-]+)/)?.[1];
  const res = await fetch(`${BASE}/api/auth/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(otp ? { email, otp } : { token: tok }) });
  const json = await res.json();
  if (res.status !== 200) throw new Error(`verify ${res.status}`);
  return { csrf: json.csrfToken, cookie: Object.entries(parseCookies(res.headers.getSetCookie())).map(([k, v]) => `${k}=${v}`).join('; ') };
}
const authed = (s, method, path, body) =>
  fetch(`${BASE}${path}`, { method, headers: { cookie: s.cookie, 'x-csrf-token': s.csrf, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));

async function inbound(raw, { to, secret = SECRET, name = 'inbound.eml' } = {}) {
  const fd = new FormData();
  fd.append('file', new Blob([raw], { type: 'message/rfc822' }), name);
  const headers = { 'x-domainpulse-envelope-from': 'noreply-dmarc-support@google.com' };
  if (secret) headers['x-domainpulse-inbound-secret'] = secret;
  if (to) headers['x-domainpulse-envelope-to'] = to;
  const r = await fetch(`${BASE}/api/dmarc-inbound/email`, { method: 'POST', headers, body: fd });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

(async () => {
  await new Promise((r) => sink.listen(2525, '127.0.0.1', r));
  try {
    const s = await login(`qa-inbound-${stamp}@example.com`);
    const d = await authed(s, 'POST', '/api/domains', { domain: DOMAIN });
    check('domain created', d.status === 201 || d.status === 200, String(d.status));
    const id = d.json.id;
    const setup = await authed(s, 'GET', `/api/domains/${id}/dmarc/setup`);
    const rcpt = setup.json?.reportingAddress || setup.json?.address?.reportingAddress;
    check('reporting address issued under inbound domain', Boolean(rcpt) && rcpt.endsWith(`@${INBOUND_DOMAIN}`), rcpt);

    // --- security negatives (nothing must be stored) ---
    const eml0 = buildDmarcEml({ domain: DOMAIN, to: rcpt, day: 0, format: 'gzip' });
    check('no secret → 400', (await inbound(eml0, { to: rcpt, secret: '' })).status === 400);
    check('wrong secret → 401', (await inbound(eml0, { to: rcpt, secret: 'x'.repeat(SECRET.length) })).status === 401);
    check('unknown recipient → 404', (await inbound(eml0, { to: `dmarc-nope@${INBOUND_DOMAIN}` })).status === 404);
    check('foreign-domain recipient → 404', (await inbound(eml0, { to: 'dmarc-x@evil.example' })).status === 404);
    check('no envelope recipient → 400', (await inbound(eml0, {})).status === 400);
    check('non-MIME body → 400', (await inbound(Buffer.from('<feedback/>'), { to: rcpt })).status === 400);
    const big = Buffer.concat([Buffer.from('From: a@b.test\r\n\r\n'), Buffer.alloc(11 * 1024 * 1024, 65)]);
    const bigRes = await inbound(big, { to: rcpt });
    check('over 10 MiB rejected (413)', bigRes.status === 413, String(bigRes.status));

    // --- accepted deliveries: 7 daily reports in 3 formats ---
    const fmts = ['gzip', 'zip', 'xml', 'gzip', 'zip', 'xml', 'gzip'];
    let accepted = 0;
    for (let day = 0; day < 7; day++) {
      const r = await inbound(buildDmarcEml({ domain: DOMAIN, to: rcpt, day, format: fmts[day] }), { to: rcpt });
      if (r.status === 202 && r.json?.status === 'QUEUED') accepted++;
    }
    check('7 messages accepted (202 QUEUED)', accepted === 7, `${accepted}/7`);
    const dupRaw = buildDmarcEml({ domain: DOMAIN, to: rcpt, day: 20, format: 'gzip', reportId: 'dup-1' });
    const a = await inbound(dupRaw, { to: rcpt });
    const b = await inbound(dupRaw, { to: rcpt });
    check('identical message redelivered → DUPLICATE, same import not re-queued', a.json?.status === 'QUEUED' && b.json?.status === 'DUPLICATE', `${a.json?.status}/${b.json?.status}`);

    // --- hostile attachments: must be accepted at intake, then FAIL safely in the worker ---
    const xxe = `<?xml version="1.0"?><!DOCTYPE feedback [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><feedback><report_metadata><org_name>&xxe;</org_name></report_metadata></feedback>`;
    const hostile = buildDmarcEml({ domain: DOMAIN, to: rcpt, day: 30, format: 'xml' }).toString('latin1').replace(/Content-Transfer-Encoding: base64[\s\S]*?--dpboundary--/, `Content-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="x.xml"\r\n\r\n${Buffer.from(xxe).toString('base64')}\r\n--dpboundary--`);
    const h = await inbound(Buffer.from(hostile, 'latin1'), { to: rcpt });
    check('XXE message accepted for (safe) async processing', h.status === 202, String(h.status));
    const bomb = zlib.gzipSync(Buffer.alloc(40 * 1024 * 1024, 32));
    const bombEml = buildDmarcEml({ domain: DOMAIN, to: rcpt, day: 31, format: 'xml' }).toString('latin1').replace(/Content-Transfer-Encoding: base64[\s\S]*?--dpboundary--/, `Content-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="b.xml.gz"\r\n\r\n${bomb.toString('base64').replace(/(.{76})/g, '$1\r\n')}\r\n--dpboundary--`).replace(/name="[^"]*"/, 'name="b.xml.gz"');
    const bm = await inbound(Buffer.from(bombEml, 'latin1'), { to: rcpt });
    check('gzip bomb message accepted for (safe) async processing', bm.status === 202, String(bm.status));

    // --- worker processing ---
    let items = [];
    for (let i = 0; i < 40; i++) {
      const imp = (await authed(s, 'GET', `/api/domains/${id}/dmarc/imports`)).json;
      items = Array.isArray(imp) ? imp : imp?.items ?? [];
      if (items.length >= 10 && items.every((x) => !['QUEUED', 'PROCESSING'].includes(x.status))) break;
      await sleep(1000);
    }
    const by = (st) => items.filter((x) => x.status === st).length;
    console.log('  import statuses:', JSON.stringify(items.map((x) => x.status)));
    check('all imports reached a terminal state', items.length >= 10 && items.every((x) => !['QUEUED', 'PROCESSING'].includes(x.status)));
    check('8 good reports PROCESSED (7 days + dup-1)', by('PROCESSED') === 8, `PROCESSED=${by('PROCESSED')}`);
    const failed = items.filter((x) => x.status === 'FAILED');
    console.log('  failed imports:', JSON.stringify(failed.map((x) => x.errorCode)));
    check('XXE and gzip bomb FAILED safely (not processed)', failed.length === 2, `FAILED=${failed.length}`);
    check('failure detail does not leak file contents', failed.every((x) => !/root:|passwd/i.test(JSON.stringify(x))));
    check('every import has source INBOUND_EMAIL', items.length > 0 && items.every((x) => x.source === 'INBOUND_EMAIL'));
    const reports = (await authed(s, 'GET', `/api/domains/${id}/dmarc/reports`)).json;
    const nReports = (reports?.items ?? reports ?? []).length;
    check('8 aggregate reports persisted', nReports === 8, String(nReports));
    const senders = (await authed(s, 'GET', `/api/domains/${id}/dmarc/senders`)).json;
    const list = senders?.items ?? senders ?? [];
    check('senders identified from records', Array.isArray(list) && list.length >= 2, `${list.length} senders`);
    const rd = (await authed(s, 'GET', `/api/domains/${id}/dmarc/readiness`)).json;
    console.log('  readiness:', JSON.stringify(rd).slice(0, 220));
  } catch (e) {
    check('script error', false, String(e.message || e));
  } finally {
    sink.close();
    const failed = results.filter((x) => !x).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed`);
    process.exit(failed ? 1 : 0);
  }
})();
