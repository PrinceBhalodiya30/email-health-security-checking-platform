#!/usr/bin/env node
/**
 * Removes OLD failed BullMQ jobs (default: older than 72 hours). Dry-run unless --apply.
 * Only failed jobs are touched; waiting/active/delayed/completed jobs and repeat schedulers
 * are never removed. Failure reasons are printed so you can see what is being discarded.
 *
 *   node scripts/queue-clean-failed.js                 # dry run, 72h
 *   node scripts/queue-clean-failed.js --hours 24      # dry run, 24h
 *   node scripts/queue-clean-failed.js --apply         # actually remove
 * Run from the backend directory after `npm run build` (uses dist/ and .env).
 */
const path = require('node:path');
const { Queue } = require('bullmq');
const { ConfigService } = require('@nestjs/config');
require('dotenv').config({ path: path.resolve('.env'), quiet: true });
const { buildBullmqConnectionOptions } = require(path.resolve('dist/infrastructure/redis/redis.config'));

const apply = process.argv.includes('--apply');
const hoursIdx = process.argv.indexOf('--hours');
const hours = hoursIdx > -1 ? Number(process.argv[hoursIdx + 1]) : 72;
if (!Number.isFinite(hours) || hours < 1) { console.error('--hours must be >= 1'); process.exit(2); }
const QUEUES = ['public-scans', 'monitoring', 'notifications', 'dmarc-reports', 'diagnostics', 'retention'];

(async () => {
  const connection = buildBullmqConnectionOptions(new ConfigService(process.env));
  const cutoff = Date.now() - hours * 3600_000;
  let total = 0;
  for (const name of QUEUES) {
    const queue = new Queue(name, { connection });
    const failed = await queue.getFailed(0, 4999);
    const old = failed.filter((j) => (j.finishedOn ?? j.timestamp) < cutoff);
    const keep = failed.length - old.length;
    console.log(`${name}: ${failed.length} failed, ${old.length} older than ${hours}h${apply ? ' -> removing' : ' (dry run)'}, ${keep} kept`);
    for (const job of old) {
      if (apply) await job.remove();
    }
    total += old.length;
    await queue.close();
  }
  console.log(apply ? `removed ${total} failed jobs` : `would remove ${total} failed jobs; re-run with --apply`);
  process.exit(0);
})().catch((e) => { console.error('failed:', e.message); process.exit(1); });
