import { Queue } from 'bullmq';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { NOTIFICATION_JOBS } from '../../../infrastructure/queue/queue.constants';
import {
  SendAlertEmailPayload,
  SendAlertWebhookPayload,
} from '../../../infrastructure/queue/queue.types';
import { NotificationsService } from './notifications.service';

/** Jest asymmetric matchers are typed `any`; keep them `unknown` when nested. */
const asMatcher = (matcher: unknown): unknown => matcher;

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

function build(
  logs: unknown[],
  queueOverrides: Record<string, jest.Mock> = {},
) {
  const queue = {
    getJob: jest.fn().mockResolvedValue(null),
    add: jest.fn().mockResolvedValue({}),
    ...queueOverrides,
  };
  const prisma = {
    notification_logs: {
      findMany: jest.fn().mockResolvedValue(logs),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    alerts: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue({
        id: 'alert-1',
        type: 'SPF_CHANGED',
        severity: 'HIGH',
        title: 'SPF changed',
        body: 'body',
        status: 'PENDING',
      }),
    },
    notification_preferences: {
      findUnique: jest.fn().mockResolvedValue({
        slack_enabled: true,
        slack_webhook_url_encrypted: 'enc',
      }),
    },
  };
  const service = new NotificationsService(
    prisma as unknown as PrismaService,
    queue as unknown as Queue<SendAlertEmailPayload | SendAlertWebhookPayload>,
  );
  return { service, queue, prisma };
}

const emailLog = {
  id: 'log-1',
  alert_id: 'alert-1',
  user_id: 'u1',
  channel: 'EMAIL',
  email: 'a@example.com',
  subject: 's',
  created_at: minutesAgo(10),
};

describe('notification enqueue recovery sweep', () => {
  it('re-enqueues a pending email intent that BullMQ never accepted, with the original idempotent jobId', async () => {
    const { service, queue } = build([emailLog]);
    const r = await service.recoverPendingNotifications();
    expect(r.requeued).toBe(1);
    expect(queue.add).toHaveBeenCalledWith(
      NOTIFICATION_JOBS.SEND_ALERT_EMAIL,
      expect.objectContaining({ notificationLogId: 'log-1' }),
      { jobId: 'notify-log-1' },
    );
  });

  it('does not duplicate when BullMQ already holds the job', async () => {
    const { service, queue } = build([emailLog], {
      getJob: jest.fn().mockResolvedValue({ id: 'notify-log-1' }),
    });
    const r = await service.recoverPendingNotifications();
    expect(r).toEqual({ requeued: 0, expired: 0, skipped: 1 });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('re-enqueues webhook intents using the webhook jobId', async () => {
    const { service, queue } = build([
      { ...emailLog, id: 'log-2', channel: 'SLACK' },
    ]);
    await service.recoverPendingNotifications();
    expect(queue.add).toHaveBeenCalledWith(
      NOTIFICATION_JOBS.SEND_ALERT_WEBHOOK,
      expect.objectContaining({ channel: 'SLACK', encryptedUrl: 'enc' }),
      { jobId: 'notify-webhook-log-2' },
    );
  });

  it('marks intents older than the retry window as terminal FAILED instead of retrying forever', async () => {
    const { service, queue, prisma } = build([
      { ...emailLog, created_at: minutesAgo(60 * 30) },
    ]);
    const r = await service.recoverPendingNotifications();
    expect(r.expired).toBe(1);
    expect(queue.add).not.toHaveBeenCalled();
    expect(prisma.notification_logs.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: asMatcher(expect.objectContaining({ status: 'FAILED' })),
      }),
    );
  });

  it('leaves the intent QUEUED when Redis is still down so the next sweep retries', async () => {
    const { service, prisma } = build([emailLog], {
      add: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    });
    const r = await service.recoverPendingNotifications();
    expect(r.skipped).toBe(1);
    expect(prisma.notification_logs.update).not.toHaveBeenCalled();
    expect(prisma.notification_logs.updateMany).not.toHaveBeenCalled();
  });
  it('fails fast instead of hanging when the queue never answers (Redis down), leaving the intent for recovery', async () => {
    const { service } = build([emailLog], {
      add: jest.fn().mockReturnValue(new Promise(() => undefined)),
    });
    const bounded = service as unknown as {
      enqueueBounded: (
        name: string,
        data: unknown,
        opts: { jobId: string },
        timeoutMs: number,
      ) => Promise<void>;
    };
    await expect(
      bounded.enqueueBounded('n', {}, { jobId: 'x' }, 50),
    ).rejects.toThrow('Queue unavailable');
  });
});
