// Live monitoring test: real API (:3100), real worker, Redis DB 7, Postgres. Scans example.com (IANA reserved).
const { login, api, sleep } = require('./lib');
const { PrismaClient } = require('../backend/node_modules/@prisma/client');
const { Queue } = require('../backend/node_modules/bullmq');
const BASE = 'http://127.0.0.1:3100';
const prisma = new PrismaClient();
const q = new Queue('monitoring', { connection: { host: 'localhost', port: 6379, db: 7 } });
const out = (k, v) => console.log(k.padEnd(40), typeof v === 'string' ? v : JSON.stringify(v));
const tick = () => q.add('monitoring.scan-tick', { correlationId: 'qa', idempotencyKey: 'qa-' + Date.now() + Math.random(), requestedAt: new Date().toISOString(), batchSize: 25 });
const row = (id) => prisma.monitoring_domains.findUnique({ where: { id } });
const runs = async (domainId) => prisma.scans.count({ where: { domain_id: domainId } });
async function waitFor(fn, ms = 60000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(1000); } return null; }

(async () => {
  const s = await login(`qa-mon-${Date.now()}@example.com`, BASE);
  const d = await api(s, 'POST', '/api/domains', { domain: 'example.com' });
  out('add domain', d.status);
  const domainId = d.json.id;
  await prisma.domains.update({ where: { id: domainId }, data: { verified_at: new Date(), verification_status: 'VERIFIED' } }).catch(async (e) => { out('verify fixture err', e.message.slice(0, 120)); });
  const en = await api(s, 'POST', `/api/domains/${domainId}/monitoring/enable`, { intervalHours: 24 });
  out('enable daily', `${en.status} ${en.text.slice(0, 200)}`);
  const mid = en.json && (en.json.id || en.json.monitoringDomainId);
  const m0 = await prisma.monitoring_domains.findFirst({ where: { domain_id: domainId } });
  out('persisted', { interval: m0.interval_hours, status: m0.status, active: m0.active });
  const scans0 = await runs(domainId);
  await tick();
  const done = await waitFor(async () => { const m = await row(m0.id); return m.last_scanned_at ? m : null; }, 90000);
  if (!done) { out('worker scan', 'TIMEOUT'); process.exit(1); }
  const scans1 = await runs(domainId);
  const hrs = (done.next_scan_at - done.last_scanned_at) / 3600000;
  out('after worker tick', { scansBefore: scans0, scansAfter: scans1, status: done.status, score: done.current_score, grade: done.current_grade, nextInHours: hrs });
  // duplicate prevention: tick twice immediately -> next_scan_at is in future so nothing due
  await tick(); await tick(); await sleep(4000);
  out('dupe ticks -> scans', await runs(domainId));
  // weekly schedule change
  const wk = await api(s, 'PATCH', `/api/domains/${domainId}/monitoring`, { intervalHours: 168 });
  out('switch to weekly', `${wk.status}`);
  out('interval persisted', (await row(m0.id)).interval_hours);
  // pause: force due, tick, expect no new scan
  const p = await api(s, 'POST', `/api/domains/${domainId}/monitoring/pause`);
  await prisma.monitoring_domains.update({ where: { id: m0.id }, data: { next_scan_at: new Date(Date.now() - 1000) } });
  const before = await runs(domainId);
  await tick(); await sleep(6000);
  out('pause', `${p.status} status=${(await row(m0.id)).status}; scans while paused: ${(await runs(domainId)) - before}`);
  const r = await api(s, 'POST', `/api/domains/${domainId}/monitoring/resume`);
  out('resume', `${r.status} status=${(await row(m0.id)).status}`);
  await tick();
  const resumed = await waitFor(async () => (await runs(domainId)) > before, 90000);
  const fin = await row(m0.id);
  out('scan after resume', { ran: !!resumed, nextInHours: (fin.next_scan_at - fin.last_scanned_at) / 3600000 });
  // viewer restriction via backend is covered in live-p1-final; cleanup
  await api(s, 'DELETE', `/api/domains/${domainId}`);
  await q.close(); await prisma.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
