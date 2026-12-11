#!/usr/bin/env node
/**
 * Read-only MX STARTTLS diagnostic. Uses the real compiled probe
 * (dist/.../mx-starttls.probe.js). It never sends MAIL, RCPT or DATA.
 *
 *   node scripts/mx-starttls-diagnose.js [domain ...]
 *   PROBE_DIST=/path/to/dist node scripts/mx-starttls-diagnose.js gmail.com
 *
 * Prints, per domain: MX records, raw TCP/25 reachability, then the probe
 * verdict (banner, STARTTLS, TLS version, certificate trust and expiry).
 * Exit code 0 = at least one real STARTTLS handshake completed,
 * 3 = every host was SKIPPED (port 25 filtered), 1 = other failures only.
 */
const net = require('node:net');
const path = require('node:path');
const dns = require('node:dns').promises;

const dist = process.env.PROBE_DIST || path.join(__dirname, '..', 'dist');
const { probeMxStartTls } = require(
  path.join(dist, 'modules/scanner/infrastructure/probes/mx-starttls.probe.js'),
);

const domains = process.argv.slice(2);
if (domains.length === 0) {
  domains.push('gmail.com', 'outlook.com', 'yahoo.com', 'zoho.com', 'proton.me');
}

function tcp(host, port, ms = 6000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.connect({ host, port, family: 4 });
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve({ ...r, ms: Date.now() - started });
    };
    socket.setTimeout(ms);
    socket.once('connect', () => finish({ ok: true }));
    socket.once('timeout', () => finish({ ok: false, err: 'TIMEOUT' }));
    socket.once('error', (e) => finish({ ok: false, err: e.code || e.message }));
  });
}

(async () => {
  let handshakes = 0;
  let skipped = 0;
  let total = 0;
  for (const domain of domains) {
    let mx = [];
    try {
      mx = (await dns.resolveMx(domain)).sort((a, b) => a.priority - b.priority).slice(0, 3);
    } catch (e) {
      console.log(`${domain}: MX lookup failed (${e.code})`);
      continue;
    }
    console.log(`\n== ${domain}: ${mx.map((m) => m.exchange).join(', ')}`);
    for (const { exchange } of mx) {
      total++;
      const raw = await tcp(exchange, 25);
      const r = await probeMxStartTls(exchange);
      if (r.status === 'SKIPPED') skipped++;
      if (r.tlsVersion && r.certificate) handshakes++;
      console.log(
        JSON.stringify({
          host: exchange,
          rawTcp25: raw.ok ? `open ${raw.ms}ms` : `${raw.err} ${raw.ms}ms`,
          status: r.status,
          startTlsOffered: r.startTlsOffered,
          tlsVersion: r.tlsVersion,
          cipher: r.cipher,
          certTrusted: r.certificate?.trusted ?? null,
          certIssuer: r.certificate?.issuer ?? null,
          certValidTo: r.certificate?.validTo ?? null,
          daysRemaining: r.certificate?.daysRemaining ?? null,
          detail: r.detail,
        }),
      );
    }
  }
  console.log(`\nSUMMARY hosts=${total} realHandshakes=${handshakes} skipped=${skipped}`);
  process.exit(handshakes > 0 ? 0 : skipped === total ? 3 : 1);
})();
