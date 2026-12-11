// Live test: persisted-but-never-enqueued notification is recovered by the real worker (Redis DB 7, local SMTP sink).
const fs = require('node:fs');
const path = require('node:path');
const { PrismaClient } = require('../backend/node_modules/@prisma/client');
const { Queue } = require('../backend/node_modules/bullmq');
const prisma = new PrismaClient();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mailCount = () => fs.readdirSync(path.join(__dirname, 'mail')).length;

(async () => {
  const email = `qa-recovery-${Date.now()}@example.com`;
  const user = await prisma.users.create({ data: { email } });
  const alert = await prisma.alerts.create({
    data: { user_id: user.id, type: 'DNS_RECORD_CHANGED', severity: 'HIGH', title: 'QA recovery alert', body: 'SPF changed (QA fixture)', status: 'PENDING', dedupe_key: 'qa-' + Date.now() },
  });
  const log = await prisma.notification_logs.create({
    data: {
      user_id: user.id, alert_id: alert.id, channel: 'EMAIL', email,
      template: 'alert.spf_changed', subject: '[HIGH] QA recovery alert', status: 'QUEUED',
      created_at: new Date(Date.now() - 10 * 60_000),
    },
  });
  const q = new Queue('notifications', { connection: { host: 'localhost', port: 6379, db: 7 } });
  console.log('job exists before sweep:', !!(await q.getJob(`notify-${log.id}`)));
  const before = mailCount();
  const trigger = () => q.add('notifications.recover-pending', { correlationId: 'qa', idempotencyKey: 'qa-' + Date.now(), requestedAt: new Date().toISOString() });
  await trigger();
  let row;
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    row = await prisma.notification_logs.findUnique({ where: { id: log.id } });
    if (row.status === 'SENT') break;
  }
  console.log('status after sweep 1:', row.status, '| emails delivered to sink:', mailCount() - before);
  await trigger(); await sleep(3000);
  const row2 = await prisma.notification_logs.findUnique({ where: { id: log.id } });
  console.log('status after sweep 2:', row2.status, '| total emails for this alert:', mailCount() - before, '(duplicate prevention)');
  const alertRow = await prisma.alerts.findUnique({ where: { id: alert.id } });
  console.log('alert status:', alertRow.status);
  // expiry
  const old = await prisma.notification_logs.create({
    data: { user_id: user.id, alert_id: null, channel: 'EMAIL', email, template: 'x', subject: 'x', status: 'QUEUED', created_at: new Date(Date.now() - 30 * 3600_000) },
  });
  await trigger(); await sleep(3000);
  console.log('expired intent ->', (await prisma.notification_logs.findUnique({ where: { id: old.id } })).status);
  await q.close(); await prisma.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
