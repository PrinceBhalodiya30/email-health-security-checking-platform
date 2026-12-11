// Resilience test with a PRIVATE Redis (:6390, AOF) and a private worker. Only kills processes it spawned.
const { spawn } = require('node:child_process');
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os');
const { PrismaClient } = require('../backend/node_modules/@prisma/client');
const { Queue } = require('../backend/node_modules/bullmq');
const prisma = new PrismaClient();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (k, v) => console.log(k.padEnd(46), typeof v === 'string' ? v : JSON.stringify(v));
const DIR = process.env.REDIS_DIR; const SMTP_PORT = 2526;
const mailDir = path.join(__dirname, 'mail');
const procs = [];
function start(cmd, args, opts = {}) { const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts }); procs.push(p); return p; }
const killp = (p) => { try { process.kill(p.pid); } catch {} };
const startRedis = () => start('C:/Program Files/Memurai/memurai.exe', ['--port', '6390', '--bind', '127.0.0.1', '--appendonly', 'yes', '--appendfsync', 'always', '--dir', DIR]);
const env = { ...process.env, REDIS_HOST: '127.0.0.1', REDIS_PORT: '6390', REDIS_DB: '0', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(SMTP_PORT), SMTP_USER: '', SMTP_PASS: '' };
const startWorker = () => start('node', ['dist/worker/main'], { cwd: path.join(__dirname, '../backend'), env });
const startSink = () => start('node', ['smtp-sink.js'], { cwd: __dirname, env: { ...process.env, SINK_PORT: String(SMTP_PORT) } });
const mails = () => fs.readdirSync(mailDir).length;

async function fixture(label) {
  const email = `qa-res-${label}-${Date.now()}@example.com`;
  const user = await prisma.users.create({ data: { email } });
  const alert = await prisma.alerts.create({ data: { user_id: user.id, type: 'DNS_RECORD_CHANGED', severity: 'HIGH', title: `QA ${label}`, body: 'fixture', status: 'PENDING', dedupe_key: `qa-${label}-${Date.now()}` } });
  const log = await prisma.notification_logs.create({ data: { user_id: user.id, alert_id: alert.id, channel: 'EMAIL', email, template: 'alert.x', subject: `[HIGH] QA ${label}`, status: 'QUEUED' } });
  return { email, user, alert, log };
}
const payload = (f) => ({ notificationLogId: f.log.id, alertId: f.alert.id, userId: f.user.id, email: f.email, subject: f.log.subject, textBody: 'QA body', correlationId: 'qa', idempotencyKey: `notify-${f.log.id}`, requestedAt: new Date().toISOString() });
async function enqueue(q, f) { return q.add('notifications.send-alert-email', payload(f), { jobId: `notify-${f.log.id}` }); }
const status = async (f) => (await prisma.notification_logs.findUnique({ where: { id: f.log.id } })).status;
async function until(fn, ms = 40000) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(500); } return false; }

(async () => {
  let redis = startRedis(); await sleep(2500);
  const conn = { host: '127.0.0.1', port: 6390 };
  const q = new Queue('notifications', { connection: conn, defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 2000 } } });
  let worker = startWorker(); await sleep(9000);
  out('private redis + worker up', true);

  // R3a: terminal failure (SMTP unreachable on every attempt) -> bounded retries then FAILED
  const f1 = await fixture('terminal'); await enqueue(q, f1);
  const failed = await until(async () => (await status(f1)) === 'FAILED', 40000);
  const j1 = await q.getJob(`notify-${f1.log.id}`);
  out('R3a terminal failure recorded', { logStatus: await status(f1), attemptsMade: j1 && j1.attemptsMade, bounded: failed });

  // R3b: transient failure -> first attempt fails, sink comes up, retry succeeds
  const f2 = await fixture('retry'); await enqueue(q, f2);
  await sleep(1200); const sink = startSink();
  const sent = await until(async () => (await status(f2)) === 'SENT', 40000);
  const j2 = await q.getJob(`notify-${f2.log.id}`);
  out('R3b retry-after-failure delivered', { logStatus: await status(f2), attemptsMade: j2 && j2.attemptsMade, delivered: sent });

  // R2: worker restart: job enqueued while worker is DOWN is processed after restart
  killp(worker); await sleep(2000);
  const f3 = await fixture('workerdown'); await enqueue(q, f3); await sleep(2000);
  out('R2 while worker down, status', await status(f3));
  worker = startWorker();
  out('R2 processed after worker restart', await until(async () => (await status(f3)) === 'SENT', 60000));

  // R1: redis outage + restart with a job pending in Redis (AOF) and worker stopped; worker reconnect afterwards
  killp(worker); await sleep(1500);
  const f4 = await fixture('redisrestart'); await enqueue(q, f4);
  killp(redis); await sleep(3000);
  out('R1 enqueue while redis down fails fast?', await Promise.race([enqueue(q, await fixture('x')).then(() => 'accepted?!', (e) => 'rejected: ' + String(e.message).slice(0, 40)), sleep(8000).then(() => 'hung>8s')]));
  redis = startRedis(); await sleep(3000);
  const survived = !!(await q.getJob(`notify-${f4.log.id}`));
  out('R1 job survived redis restart (AOF)', survived);
  worker = startWorker();
  out('R1 delivered after redis+worker restart', await until(async () => (await status(f4)) === 'SENT', 60000));

  // R1b: running worker survives redis restart (reconnect) and keeps consuming
  killp(redis); await sleep(3000); redis = startRedis(); await sleep(4000);
  const f5 = await fixture('reconnect'); await enqueue(q, f5);
  out('R1b running worker reconnected & delivered', await until(async () => (await status(f5)) === 'SENT', 60000));

  // duplicate prevention: same jobId re-added is ignored; only one email per log
  const m0 = mails(); await enqueue(q, f5); await enqueue(q, f5); await sleep(4000);
  out('duplicate enqueue -> extra emails', mails() - m0);

  await q.close(); await prisma.$disconnect();
  procs.forEach(killp);
})().catch((e) => { console.error(e); procs.forEach(killp); process.exit(1); });
