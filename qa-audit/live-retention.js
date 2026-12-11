// DMARC 120-day retention: upload -> worker processes -> expire import -> purge job -> verify DB + storage + derived data.
const fs = require('node:fs'); const path = require('node:path');
const { login, api, cookieHeader, sleep } = require('./lib');
const { PrismaClient } = require('../backend/node_modules/@prisma/client');
const { Queue } = require('../backend/node_modules/bullmq');
const BASE = 'http://127.0.0.1:3100'; const stamp = Date.now(); const DOMAIN = `ret-${stamp}.example.com`;
const prisma = new PrismaClient();
const out = (k, v) => console.log(k.padEnd(44), typeof v === 'string' ? v : JSON.stringify(v));
const xml = (d) => { const b = Math.floor(Date.UTC(2026, 9, 1 + d) / 1000); return `<?xml version="1.0"?><feedback><report_metadata><org_name>R</org_name><report_id>ret-${stamp}-${d}</report_id><date_range><begin>${b}</begin><end>${b + 86399}</end></date_range></report_metadata><policy_published><domain>${DOMAIN}</domain><p>none</p></policy_published><record><row><source_ip>198.51.100.10</source_ip><count>10</count><policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>pass</spf></policy_evaluated></row><identifiers><header_from>${DOMAIN}</header_from><envelope_from>bounce.klaviyo.com</envelope_from></identifiers><auth_results><dkim><domain>klaviyo.com</domain><result>pass</result></dkim><spf><domain>klaviyo.com</domain><result>pass</result></spf></auth_results></record></feedback>`; };
async function upload(s, id, name, buf) { const fd = new FormData(); fd.append('file', new Blob([buf]), name); const r = await fetch(`${BASE}/api/domains/${id}/dmarc/reports/upload`, { method: 'POST', headers: { cookie: cookieHeader(s.cookies), 'x-csrf-token': s.csrfToken }, body: fd }); return r.status; }
(async () => {
  const s = await login(`qa-ret-${stamp}@example.com`, BASE);
  const d = await api(s, 'POST', '/api/domains', { domain: DOMAIN }); const id = d.json.id;
  for (const day of [0, 1]) await upload(s, id, `d${day}.xml`, Buffer.from(xml(day)));
  for (let i = 0; i < 30; i++) { await sleep(1000); if ((await prisma.dmarc_report_imports.count({ where: { domain_id: id, status: 'PROCESSED' } })) === 2) break; }
  const imps = await prisma.dmarc_report_imports.findMany({ where: { domain_id: id } });
  const files = imps.map((i) => i.storage_key);
  out('default expires_at ~120d', imps.map((i) => Math.round((i.expires_at - i.received_at) / 86400000)));
  const counts = async () => ({ imports: await prisma.dmarc_report_imports.count({ where: { domain_id: id } }), reports: await prisma.dmarc_reports.count({ where: { domain_id: id } }), records: await prisma.dmarc_report_records.count({ where: { domain_id: id } }), senders: await prisma.dmarc_senders.count({ where: { domain_id: id } }) });
  out('before purge', await counts());
  const rd0 = (await api(s, 'GET', `/api/domains/${id}/dmarc/readiness`)).json; out('readiness before', { status: rd0.status, days: rd0.coverageDays, senders: rd0.identifiedSenders });
  // expire ONLY the first import (day 0)
  await prisma.dmarc_report_imports.update({ where: { id: imps.find((i) => i.original_name === 'd0.xml').id }, data: { expires_at: new Date(Date.now() - 1000) } });
  const q = new Queue('dmarc-reports', { connection: { host: 'localhost', port: 6379, db: 7 } });
  await q.add('dmarc-reports.purge-expired', { correlationId: 'qa', idempotencyKey: 'qa-' + stamp, requestedAt: new Date().toISOString(), batchSize: 500 });
  await sleep(5000);
  out('after purge', await counts());
  const gone = imps.filter((i) => i.original_name === 'd0.xml').map((i) => i.storage_key);
  const root = path.join(__dirname, '../backend/storage');
  const exists = (k) => { try { return fs.existsSync(path.join(root, k)) || fs.existsSync(path.join(root, 'artifacts', k)); } catch { return null; } };
  out('purged file still on disk?', gone.map(exists));
  out('retained file still on disk?', imps.filter((i) => i.original_name === 'd1.xml').map((i) => exists(i.storage_key)));
  const rd1 = (await api(s, 'GET', `/api/domains/${id}/dmarc/readiness`)).json; out('readiness after', { status: rd1.status, days: rd1.coverageDays, senders: rd1.identifiedSenders, total: rd1.totalMessages });
  const sd = await prisma.dmarc_senders.findMany({ where: { domain_id: id }, select: { provider_name: true, total_messages: true } }); out('sender aggregate after purge', sd);
  await q.close(); await prisma.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
