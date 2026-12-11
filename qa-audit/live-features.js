// Live verification of features 1.9-1.16 against the isolated stack:
// API :3100, worker, Redis DB 7, local SMTP capture sink (qa-audit/mail), real PostgreSQL, real public DNS.
// Fixture-based parts are labelled FIXTURE. Run: node qa-audit/live-features.js [domain]
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { login, api, sleep } = require('./lib');

const BASE = 'http://127.0.0.1:3100';
const DOMAIN = process.argv[2] || 'shopify.com';
const out = (k, v) => console.log(k.padEnd(52), typeof v === 'string' ? v : JSON.stringify(v));
const stamp = Date.now();

async function pub(method, p, body, headers = {}) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text };
}

function newestMailTo(addr, after) {
  const dir = path.join(__dirname, 'mail');
  const files = fs.readdirSync(dir).map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs })).filter((f) => f.t >= after).sort((a, b) => b.t - a.t);
  for (const f of files) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, f.n), 'utf8'));
    if ((m.envelope.to || []).join(',').toLowerCase().includes(addr.toLowerCase())) return m;
  }
  return null;
}

(async () => {
  // ---------------- 1.14 generators (public, stateless) ----------------
  const spf = await pub('POST', '/api/tools/records/spf', {
    domain: 'example.com', includes: ['_spf.google.com', 'spf.protection.outlook.com', 'servers.mcsv.net'], useMx: true, policy: 'softfail',
  });
  out('1.14 SPF generate', spf.status + ' ' + (spf.json && spf.json.record && spf.json.record.value));
  const la = spf.json && spf.json.lookupAnalysis;
  out('1.14 SPF nested lookup count (real DNS)', la && { total: la.totalLookupCount, top: la.topLevelLookupCount, exceeds: la.exceedsLimit, voids: la.voidLookupCount, breakdown: la.breakdown.length });
  const analyze = await pub('POST', '/api/tools/records/spf/analyze', { record: 'v=spf1 include:_spf.google.com include:spf.protection.outlook.com include:servers.mcsv.net include:mail.zendesk.com include:sendgrid.net include:spf.mandrillapp.com include:_spf.salesforce.com ~all' });
  out('1.14 SPF analyze 7 real includes', analyze.json && { total: analyze.json.lookupAnalysis.totalLookupCount, exceeds: analyze.json.lookupAnalysis.exceedsLimit, truncated: analyze.json.lookupAnalysis.truncated });
  const dm = await pub('POST', '/api/tools/records/dmarc', { domain: 'example.com', policy: 'quarantine', rua: ['dmarc@example.com'], pct: 50 });
  out('1.14 DMARC', dm.status + ' ' + (dm.json && dm.json.record.value));
  const ms = await pub('POST', '/api/tools/records/mta-sts', { domain: 'example.com', mode: 'testing', mx: ['aspmx.l.google.com'] });
  out('1.14 MTA-STS', ms.status + ' ' + JSON.stringify(ms.json && { txt: ms.json.dnsRecord.value, file: ms.json.policyFile.content }));
  const tr = await pub('POST', '/api/tools/records/tls-rpt', { domain: 'example.com', rua: ['tls@example.com'] });
  out('1.14 TLS-RPT', tr.status + ' ' + (tr.json && tr.json.record.value));
  const bad = await pub('POST', '/api/tools/records/spf', { includes: ['bad host'], ip4: ['999.1.1.1'] });
  out('1.14 invalid input -> 400', bad.status + ' ' + JSON.stringify(bad.json && bad.json.message));
  const forbid = await pub('POST', '/api/tools/records/dmarc', { policy: 'none', evil: 1 });
  out('1.14 unknown field rejected -> 400', forbid.status);

  // ---------------- scan (1.9/1.10 evidence) ----------------
  const created = await pub('POST', '/api/public/scans', { domain: DOMAIN }, { 'user-agent': 'qa-audit' });
  out('public scan create', created.status + ' ' + DOMAIN);
  const { scanId, accessToken } = created.json;
  let status;
  for (let i = 0; i < 90; i++) {
    const s = await pub('GET', `/api/public/scans/${scanId}`, undefined, { 'x-scan-token': accessToken });
    status = s.json && s.json.status;
    if (status && !['QUEUED', 'RUNNING'].includes(status)) break;
    await sleep(2000);
  }
  out('scan finished', status);
  const report = await pub('GET', `/api/public/scans/${scanId}/report`, undefined, { 'x-scan-token': accessToken });
  const tls = (report.json.checks || []).find((c) => c.checkType === 'TLS_CERTIFICATE');
  const ev = tls && tls.evidenceSummary;
  out('1.10 TLS check status', tls && { status: tls.status, summary: tls.summary });
  out('1.10 website evidence', ev && ev.website && { host: ev.website.host, cert: ev.website.certificate.status, trusted: ev.website.certificate.trusted, days: ev.website.certificate.daysRemaining, redirect: ev.website.httpToHttpsRedirect.status + ' ' + ev.website.httpToHttpsRedirect.httpStatus, hsts: ev.website.hsts.status + ' ' + ev.website.hsts.header });
  out('1.9 mail-server evidence (real port 25)', ev && ev.mailServers && { overall: ev.mailServers.overall, hosts: ev.mailServers.hosts.map((h) => `${h.host}:${h.status}${h.tlsVersion ? ':' + h.tlsVersion : ''}${h.skippedReason ? ':' + h.skippedReason.slice(0, 60) : ''}`) });
  out('1.3 detected platforms', (report.json.detectedPlatforms || []).map((p) => `${p.platform}=${p.authStatus}`));
  out('1.4 sender rules', (report.json.senderRules || []).map((r) => `${r.id}=${r.status}`));
  out('1.5 blocklists', (() => { const b = (report.json.checks || []).find((c) => c.checkType === 'BLOCKLISTS'); return b && { status: b.status, summary: b.summary }; })());

  // ---------------- auth, claim ----------------
  const owner = await login(`qa-feat-owner-${stamp}@example.com`, BASE);
  const other = await login(`qa-feat-other-${stamp}@example.com`, BASE);
  const claim = await api(owner, 'POST', `/api/scans/${scanId}/claim`, { capabilityToken: accessToken });
  out('claim scan', claim.status);

  // ---------------- 1.6 recheck TLS ----------------
  const rc = await api(owner, 'POST', `/api/scans/${scanId}/recheck-check`, { checkType: 'TLS_CERTIFICATE' });
  out('1.6 recheck TLS_CERTIFICATE', rc.status + ' ' + JSON.stringify(rc.json && { outcome: rc.json.outcome, cur: rc.json.currentStatus, prevScore: rc.json.previousScore, newScore: rc.json.newScore, delta: rc.json.scoreDelta }));
  const rcDmarc = await api(owner, 'POST', `/api/scans/${scanId}/recheck-check`, { checkType: 'DMARC' });
  out('1.6 recheck DMARC', rcDmarc.status + ' ' + JSON.stringify(rcDmarc.json && { outcome: rcDmarc.json.outcome, delta: rcDmarc.json.scoreDelta }));

  // ---------------- 1.12 share links ----------------
  const link = await api(owner, 'POST', `/api/scans/${scanId}/share-links`, { expiresInDays: 30 });
  out('1.12 create 30-day link', link.status + ' ' + JSON.stringify(link.json && { path: link.json.path.slice(0, 20) + '...', expiresAt: link.json.expiresAt, days: link.json.expiresInDays }));
  const token = link.json.token;
  const viewShared = await pub('GET', `/api/public/shared-reports/${token}`);
  out('1.12 anonymous view via link', viewShared.status + ' domain=' + (viewShared.json && viewShared.json.domain));
  const leak = JSON.stringify(viewShared.json || {});
  out('1.12 report leaks capability token/user id?', { token: leak.includes(accessToken), email: leak.includes('qa-feat-owner') });
  const otherCreate = await api(other, 'POST', `/api/scans/${scanId}/share-links`, { expiresInDays: 30 });
  out('1.12 other user create link -> denied', otherCreate.status);
  const otherRevoke = await api(other, 'DELETE', `/api/scans/${scanId}/share-links`);
  out('1.12 other user revoke -> denied', otherRevoke.status);
  const tampered = await pub('GET', `/api/public/shared-reports/${token.slice(0, -3)}AAA`);
  out('1.12 tampered signature -> 404', tampered.status);
  const noAuth = await pub('POST', `/api/scans/${scanId}/share-links`, { expiresInDays: 30 });
  out('1.12 unauthenticated create -> 401/403', noAuth.status);
  // FIXTURE: an expired link signed with the server's dev secret (cannot wait 30 days).
  const secret = process.env.IP_HASH_SECRET_FOR_QA || 'dev-ip-hash-secret-change-in-production';
  const key = crypto.createHash('sha256').update(`share-link:v1:${secret}`).digest();
  const body = Buffer.from(JSON.stringify({ v: 1, s: scanId, i: Date.now() - 31 * 86400000, e: Date.now() - 1000 })).toString('base64url');
  const expiredTok = `${body}.${crypto.createHmac('sha256', key).update(body).digest('base64url')}`;
  const expired = await pub('GET', `/api/public/shared-reports/${expiredTok}`);
  out('1.12 FIXTURE expired (validly signed) link -> 410', expired.status + ' ' + (expired.json && expired.json.message));
  const revoke = await api(owner, 'DELETE', `/api/scans/${scanId}/share-links`);
  out('1.12 owner revoke', revoke.status);
  const afterRevoke = await pub('GET', `/api/public/shared-reports/${token}`);
  out('1.12 revoked link -> 410', afterRevoke.status);
  await sleep(1100);
  const link2 = await api(owner, 'POST', `/api/scans/${scanId}/share-links`, { expiresInDays: 30 });
  const again = await pub('GET', `/api/public/shared-reports/${link2.json.token}`);
  out('1.12 new link after revoke works', again.status);

  // ---------------- 1.13 email fixes ----------------
  const plan = await api(owner, 'POST', `/api/fix-plans/from-scan/${scanId}`);
  out('fix plan', plan.status + ' steps=' + (plan.json && plan.json.steps && plan.json.steps.length));
  const dev = `dev-${stamp}@agency.example`;
  const t0 = Date.now() - 500;
  const badEmail = await api(owner, 'POST', `/api/fix-plans/by-scan/${scanId}/email`, { developerEmail: 'not-an-email' });
  out('1.13 invalid email -> 400', badEmail.status);
  const strangerSend = await api(other, 'POST', `/api/fix-plans/by-scan/${scanId}/email`, { developerEmail: dev });
  out('1.13 other user -> denied', strangerSend.status);
  const sent = await api(owner, 'POST', `/api/fix-plans/by-scan/${scanId}/email`, { developerEmail: dev, note: 'Please apply these today.' });
  out('1.13 send', sent.status + ' ' + JSON.stringify(sent.json));
  let mail = null;
  for (let i = 0; i < 20 && !mail; i++) { await sleep(300); mail = newestMailTo(dev, t0); }
  if (mail) {
    const raw = mail.raw.replace(/\r\n[ \t]+/g, ' ').replace(/=\r\n/g, '').replace(/=3D/g, '=');
    out('1.13 captured To/Reply-To', { rcpt: mail.envelope.to, replyTo: (raw.match(/^Reply-To: (.*)$/im) || [])[1], from: (raw.match(/^From: (.*)$/im) || [])[1] });
    const types = (raw.match(/Type: TXT/g) || []).length;
    out('1.13 body has exact values', { typeRows: types, hasCurrent: /Current value:/.test(raw), hasNew: /New value:/.test(raw), note: raw.includes('Please apply these today.') });
    fs.writeFileSync(path.join(__dirname, 'run', 'fix-email-sample.txt'), raw);
  } else out('1.13 captured mail', 'NOT FOUND');
  for (let i = 0; i < 3; i++) await api(owner, 'POST', `/api/fix-plans/by-scan/${scanId}/email`, { developerEmail: dev });
  const limited = await api(owner, 'POST', `/api/fix-plans/by-scan/${scanId}/email`, { developerEmail: dev });
  out('1.13 per-recipient daily limit -> 429', limited.status);
  console.log('SCAN_ID=' + scanId);
})().catch((e) => { console.error(e); process.exit(1); });
