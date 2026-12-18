/**
 * Phase 3 worker-reliability checks against REAL Redis + BullMQ (BE-04..06).
 * Opt-in:  LIVE_REDIS_E2E=1 npm run test:e2e -- phase3-worker-reliability
 *
 * Isolation: every queue lives under a random BullMQ key prefix that is
 * obliterated afterwards, so the application's own queues are never touched.
 * The real NotificationsProcessor / DmarcReportProcessor classes run inside a
 * real BullMQ Worker; only their database/email collaborators are fakes.
 */
import { Job, Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../src/infrastructure/database/prisma.service';
import { EmailProvider } from '../src/infrastructure/email/email-provider.interface';
import {
  ALL_QUEUE_NAMES,
  DMARC_REPORT_JOBS,
  NOTIFICATION_JOBS,
} from '../src/infrastructure/queue/queue.constants';
import { QueueHealthService } from '../src/infrastructure/queue/queue-health.service';
import { RedisService } from '../src/infrastructure/redis/redis.service';
import { DmarcService } from '../src/modules/dmarc/application/dmarc.service';
import { DmarcReportProcessor } from '../src/worker/processors/dmarc-report.processor';
import { NotificationsProcessor } from '../src/worker/processors/notifications.processor';

const live = process.env.LIVE_REDIS_E2E === '1';
const d = live ? describe : describe.skip;

const prefix = `p3test-${randomBytes(4).toString('hex')}`;
const connection = new IORedis({
  host: process.env.REDIS_HOST ?? 'localhost',
  port: Number(process.env.REDIS_PORT ?? 6379),
  password: process.env.REDIS_PASSWORD || undefined,
  maxRetriesPerRequest: null,
});

const RETRY = { attempts: 3, backoff: { type: 'fixed', delay: 50 } } as const;

async function settle(job: Job, timeoutMs = 10_000): Promise<string> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const state = await job.getState();
    if (state === 'completed' || state === 'failed') return state;
    if (Date.now() > end) throw new Error(`job stuck in ${state}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

d('Phase 3 worker reliability (real Redis/BullMQ)', () => {
  const queues: Queue[] = [];
  const workers: Worker[] = [];

  function open(name: string, handler: (job: Job) => Promise<unknown>): Queue {
    const queue = new Queue(name, { connection, prefix });
    const worker = new Worker(name, handler, { connection, prefix });
    queues.push(queue);
    workers.push(worker);
    return queue;
  }

  afterAll(async () => {
    await Promise.all(workers.map((w) => w.close()));
    for (const q of queues) await q.obliterate({ force: true });
    await Promise.all(queues.map((q) => q.close()));
    connection.disconnect();
  });

  describe('BE-05 notifications', () => {
    const logs = { findUnique: jest.fn(), update: jest.fn() };
    const alerts = { updateMany: jest.fn() };
    const sendEmail = jest.fn();
    const processor = new NotificationsProcessor(
      { notification_logs: logs, alerts } as unknown as PrismaService,
      { sendEmail } satisfies EmailProvider,
    );
    const queue = open('notifications', (job) =>
      processor.process(job as Parameters<typeof processor.process>[0]),
    );
    const data = {
      notificationLogId: 'log-1',
      alertId: 'alert-1',
      userId: 'u1',
      email: 'a@example.invalid',
      subject: 'Alert',
      textBody: 'body',
      correlationId: 'corr',
      idempotencyKey: 'k',
      requestedAt: new Date().toISOString(),
    };

    beforeEach(() => {
      jest.resetAllMocks();
      logs.findUnique.mockResolvedValue({ id: 'log-1', status: 'QUEUED' });
      logs.update.mockResolvedValue({});
      alerts.updateMany.mockResolvedValue({ count: 1 });
    });

    it('a delivery that keeps failing ends as a FAILED job after all attempts (not completed)', async () => {
      sendEmail.mockResolvedValue({ accepted: false, status: 'FAILED' });
      const job = await queue.add(NOTIFICATION_JOBS.SEND_ALERT_EMAIL, data, {
        ...RETRY,
      });
      expect(await settle(job)).toBe('failed');
      const done = await queue.getJob(job.id as string);
      expect(done?.attemptsMade).toBe(3);
      expect(sendEmail).toHaveBeenCalledTimes(3);
      expect(alerts.updateMany).toHaveBeenCalledTimes(1);
    });

    it('a transient failure is retried and the job then completes', async () => {
      sendEmail
        .mockResolvedValueOnce({ accepted: false, status: 'FAILED' })
        .mockResolvedValueOnce({ accepted: true, status: 'SENT' });
      const job = await queue.add(NOTIFICATION_JOBS.SEND_ALERT_EMAIL, data, {
        ...RETRY,
      });
      expect(await settle(job)).toBe('completed');
      expect(sendEmail).toHaveBeenCalledTimes(2);
    });

    it('a permanent failure (NOT_CONFIGURED) is not retried', async () => {
      sendEmail.mockResolvedValue({
        accepted: false,
        status: 'NOT_CONFIGURED',
      });
      const job = await queue.add(NOTIFICATION_JOBS.SEND_ALERT_EMAIL, data, {
        ...RETRY,
      });
      expect(await settle(job)).toBe('failed');
      expect(sendEmail).toHaveBeenCalledTimes(1);
    });

    it('a payload without idempotencyKey fails immediately without sending', async () => {
      const job = await queue.add(
        NOTIFICATION_JOBS.SEND_ALERT_EMAIL,
        { ...data, idempotencyKey: '' },
        { ...RETRY },
      );
      expect(await settle(job)).toBe('failed');
      expect(sendEmail).not.toHaveBeenCalled();
    });
  });

  describe('BE-06 DMARC import', () => {
    const processImport = jest.fn();
    const processor = new DmarcReportProcessor({
      processImport,
    } as unknown as DmarcService);
    const queue = open('dmarc-reports', (job) =>
      processor.process(job as Parameters<typeof processor.process>[0]),
    );
    const data = {
      importId: 'i1',
      domainId: 'd1',
      userId: 'u1',
      correlationId: 'c',
      idempotencyKey: 'k',
      requestedAt: new Date().toISOString(),
    };

    beforeEach(() => processImport.mockReset());

    it('passes finalAttempt=false until the last real BullMQ attempt', async () => {
      processImport.mockRejectedValue(new Error('transient'));
      const job = await queue.add(DMARC_REPORT_JOBS.PROCESS_IMPORT, data, {
        ...RETRY,
      });
      expect(await settle(job)).toBe('failed');
      expect(
        (processImport.mock.calls as Array<[string, unknown]>).map((c) => c[1]),
      ).toEqual([
        { finalAttempt: false },
        { finalAttempt: false },
        { finalAttempt: true },
      ]);
    });
  });

  describe('BE-04 queue health', () => {
    it('reports all 8 queues from live Redis', async () => {
      const probe = new Queue('p3-probe', { connection, prefix });
      queues.push(probe);
      const byName = Object.fromEntries(
        ALL_QUEUE_NAMES.map((n) => {
          const q = new Queue(n, { connection, prefix });
          queues.push(q);
          return [n, q];
        }),
      ) as Record<(typeof ALL_QUEUE_NAMES)[number], Queue>;
      const service = new QueueHealthService(
        { ping: () => Promise.resolve(true) } as unknown as RedisService,
        byName.diagnostics,
        byName['public-scans'],
        byName.monitoring,
        byName.notifications,
        byName['dmarc-reports'],
        byName.retention,
        byName.cloudflare,
        byName['done-for-you'],
      );
      const snapshot = await service.getAllQueuesHealth();
      expect(snapshot.queues.map((q) => q.queueName).sort()).toEqual(
        [...ALL_QUEUE_NAMES].sort(),
      );
      for (const entry of snapshot.queues) {
        expect(entry.counts).toBeDefined();
        expect(entry.isPaused).toBe(false);
      }
    });
  });
});
