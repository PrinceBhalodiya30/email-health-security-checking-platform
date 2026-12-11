// Workflow B: monitored domain -> worker scan -> controlled baseline change -> alert -> notification. Duplicate check.
const fs = require('node:fs'); const path = require('node:path');
const { login, api, sleep } = require('./lib');
const { PrismaClient } = require('../backend/node_modules/@prisma/client');
const { Queue } = require('../backend/node_modules/bullmq');
const BASE = 'http://127.0.0.1:3100';
const prisma = new PrismaClient();
const q = new Queue('monitoring', { connection: { host: 'localhost', port: 6379, db: 7 } });
const out = (k, v) => console.log(k.padEnd(36), typeof v === 'string' ? v : JSON.stringify(v));
const tick = () => q.add('monitoring.scan-tick', { correlationId: 'qa', idempotencyKey: 'qa-' + Math.random(), requestedAt: new Date().toISOString(), batchSize: 25 });
const mails = () => fs.readdirSync(path.join(__dirname, 'mail')).length;
async function waitFor(fn, ms = 90000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(1000); } return null; }

(async () => {
  const email = `qa-chg2-${Date.now()}@example.com`;
  const s = await login(email, BASE);
  const d = await api(s, 'POST', '/api/domains', { domain: 'progressiveparts.com' });
  if (!d.json || !d.json.id) { console.log('create domain failed', d.status, d.text.slice(0,300)); process.exit(1); }
  const domainId = d.json.id;
  await prisma.domains.update({ where: { id: domainId }, data: { verified_at: new Date(), verification_status: 'VERIFIED' } });
  await api(s, 'POST', `/api/domains/${domainId}/monitoring/enable`, { intervalHours: 24 });
  const m = await prisma.monitoring_domains.findFirst({ where: { domain_id: domainId } });
  await tick();
  await waitFor(async () => (await prisma.monitoring_domains.findUnique({ where: { id: m.id } })).baseline_scan_id);
  out('baseline stored', !!(await prisma.monitoring_domains.findUnique({ where: { id: m.id } })).baseline_scan_id);
  const alerts = () => prisma.alerts.findMany({ where: { user_id: s.userId }, orderBy: { created_at: 'asc' }, select: { type: true, severity: true, title: true, status: true, dedupe_key: true } });
  out('alerts after baseline', (await alerts()).length);

  async function tamper() {
    const cur = await prisma.monitoring_domains.findUnique({ where: { id: m.id } });
    const st = JSON.parse(JSON.stringify(cur.last_good_state));
    st.DKIM = { status: 'PASS', normalizedValue: 'selector9' };
    st.NAMESERVERS = { status: 'PASS', normalizedValue: 'ns1.old-provider.test, ns2.old-provider.test' };
    if (st.BLOCKLISTS) st.BLOCKLISTS.status = 'FAIL';
    await prisma.monitoring_domains.update({ where: { id: m.id }, data: { last_good_state: st, current_score: 100, next_scan_at: new Date(Date.now() - 1000) } });
  }
  const m0 = mails();
  await tamper(); await tick();
  await waitFor(async () => (await alerts()).length > 0);
  await sleep(8000);
  const a1 = await alerts();
  out('alerts after change #1', a1);
  out('notification logs', await prisma.notification_logs.groupBy({ by: ['status', 'channel'], where: { user_id: s.userId }, _count: true }));
  out('emails to sink for user', mails() - m0);
  // same condition detected again -> must not create a duplicate
  await tamper(); await tick(); await sleep(15000);
  out('alerts after identical change #2', (await alerts()).length);
  out('baseline keys', Object.keys((await prisma.monitoring_domains.findUnique({ where: { id: m.id } })).last_good_state));
  const list = await api(s, 'GET', `/api/alerts?domainId=${domainId}`);
  out('alerts API', `${list.status} total=${list.json && list.json.total}`);

  await q.close(); await prisma.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
