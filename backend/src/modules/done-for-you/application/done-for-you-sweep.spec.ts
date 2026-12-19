import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { ScanOrchestratorService } from '../../scanner/application/scan-orchestrator.service';
import { DoneForYouBackgroundService } from './done-for-you-background.service';
import { OrderMetadataWriter } from './order-metadata.writer';

const NOW = new Date('2026-12-31T00:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 24 * 3_600_000);

function build(
  opts: {
    retryOrders?: string[];
    recoverOrders?: string[];
    followUpJobs?: string[];
    jobs?: Record<string, unknown>[];
    orderMeta?: unknown;
    jobStatus?: string;
    accepted?: boolean;
    closeCount?: number;
    slaSeen?: boolean;
    abandoned?: { id: string }[];
  } = {},
) {
  const queryRaw = jest
    .fn()
    .mockResolvedValueOnce((opts.retryOrders ?? []).map((id) => ({ id })))
    .mockResolvedValueOnce((opts.recoverOrders ?? []).map((id) => ({ id })))
    .mockResolvedValueOnce((opts.followUpJobs ?? []).map((id) => ({ id })));
  const tx = {
    service_jobs: {
      updateMany: jest.fn().mockResolvedValue({ count: opts.closeCount ?? 1 }),
    },
    audit_logs: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $queryRaw: queryRaw,
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    audit_logs: {
      findFirst: jest.fn().mockResolvedValue(opts.slaSeen ? { id: 'a' } : null),
      create: jest.fn().mockResolvedValue({}),
    },
    orders: {
      findMany: jest.fn().mockResolvedValue(opts.abandoned ?? []),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn().mockResolvedValue({
        id: 'o1',
        status: 'PAID',
        customer_email: 'a@b.example',
        domain_name: 'shop.example',
        metadata: opts.orderMeta ?? null,
        service_jobs: { status: opts.jobStatus ?? 'AWAITING_ACCESS' },
      }),
    },
    service_jobs: { findMany: jest.fn().mockResolvedValue(opts.jobs ?? []) },
  };
  const metadata = { mergeKey: jest.fn().mockResolvedValue(undefined) };
  const email = {
    sendEmail: jest
      .fn()
      .mockResolvedValue({ accepted: opts.accepted ?? true, status: 'SENT' }),
  };
  const service = new DoneForYouBackgroundService(
    prisma as unknown as PrismaService,
    { get: (_k: string, d: string) => d } as unknown as ConfigService,
    metadata as unknown as OrderMetadataWriter,
    {} as unknown as ScanOrchestratorService,
    email,
  );
  return { service, prisma, metadata, email, tx };
}

const payload = {
  correlationId: 'c',
  idempotencyKey: 'i',
  requestedAt: NOW.toISOString(),
  batchSize: 100,
};
const waitingJob = (
  days: number,
  status = 'AWAITING_ACCESS',
  /** Days ago a reminder for this wait was delivered, if any. */
  reminderSentDaysAgo?: number,
) => ({
  id: 'j1',
  order_id: 'o1',
  status,
  updated_at: daysAgo(days),
  orders: {
    metadata:
      reminderSentDaysAgo === undefined
        ? null
        : {
            notifications: {
              STALE_REMINDER_2: {
                key: `waiting-${daysAgo(days).getTime()}`,
                sentAt: daysAgo(reminderSentDaysAgo).toISOString(),
              },
            },
          },
  },
});

describe('DoneForYouBackgroundService.runSweep', () => {
  it('re-sends a marked email once, then clears the marker', async () => {
    const t = build({
      retryOrders: ['o1'],
      orderMeta: {
        emailRetry: {
          AWAITING_ACCESS: {
            eventKey: 'k',
            failedAt: daysAgo(1).toISOString(),
          },
        },
      },
    });
    const res = await t.service.runSweep(payload, NOW);
    expect(t.email.sendEmail).toHaveBeenCalledTimes(1);
    expect(t.metadata.mergeKey).toHaveBeenCalledWith('o1', 'emailRetry', {
      AWAITING_ACCESS: null,
    });
    expect(res.retried).toBe(1);
  });

  it('keeps the marker when delivery fails so the next sweep retries', async () => {
    const t = build({
      retryOrders: ['o1'],
      accepted: false,
      orderMeta: {
        emailRetry: {
          AWAITING_ACCESS: {
            eventKey: 'k',
            failedAt: daysAgo(1).toISOString(),
          },
        },
      },
    });
    const res = await t.service.runSweep(payload, NOW);
    expect(t.metadata.mergeKey).not.toHaveBeenCalled();
    expect(res.failed).toBe(1);
    expect(res.outcome).toBe('completed_with_failures');
  });

  it('drops an expired marker without sending', async () => {
    const t = build({
      retryOrders: ['o1'],
      orderMeta: {
        emailRetry: {
          AWAITING_ACCESS: {
            eventKey: 'k',
            failedAt: daysAgo(8).toISOString(),
          },
        },
      },
    });
    await t.service.runSweep(payload, NOW);
    expect(t.email.sendEmail).not.toHaveBeenCalled();
    expect(t.metadata.mergeKey).toHaveBeenCalledWith('o1', 'emailRetry', {
      AWAITING_ACCESS: null,
    });
  });

  it('does not re-send a marked email that was already delivered', async () => {
    const t = build({
      retryOrders: ['o1'],
      orderMeta: {
        notifications: { AWAITING_ACCESS: { key: 'k' } },
        emailRetry: {
          AWAITING_ACCESS: {
            eventKey: 'k',
            failedAt: daysAgo(1).toISOString(),
          },
        },
      },
    });
    await t.service.runSweep(payload, NOW);
    expect(t.email.sendEmail).not.toHaveBeenCalled();
    expect(t.metadata.mergeKey).toHaveBeenCalledTimes(1);
  });

  it('recovers a missing ORDER_RECEIVED email', async () => {
    const t = build({ recoverOrders: ['o1'] });
    t.prisma.orders.findUnique.mockResolvedValue({
      id: 'o1',
      status: 'PAID',
      customer_email: 'a@b.example',
      domain_name: 'shop.example',
      metadata: null,
      service_jobs: { status: 'QUEUED' },
    });
    const res = await t.service.runSweep(payload, NOW);
    expect(t.email.sendEmail).toHaveBeenCalledTimes(1);
    expect(res.recovered).toBe(1);
  });

  it.each([
    [4, 0],
    [5, 1],
    [12, 1],
  ])('a job waiting %i days sends %i reminder', async (days, sent) => {
    const t = build({ jobs: [waitingJob(days)] });
    const res = await t.service.runSweep(payload, NOW);
    expect(t.email.sendEmail).toHaveBeenCalledTimes(sent);
    expect(res.reminded).toBe(sent);
    expect(t.tx.service_jobs.updateMany).not.toHaveBeenCalled();
  });

  it('does not repeat a reminder already sent for this wait', async () => {
    const since = daysAgo(6);
    const t = build({
      jobs: [waitingJob(6)],
      orderMeta: {
        notifications: {
          STALE_REMINDER_1: { key: `waiting-${since.getTime()}` },
        },
      },
    });
    const res = await t.service.runSweep(payload, NOW);
    expect(t.email.sendEmail).not.toHaveBeenCalled();
    expect(res.reminded).toBe(0);
  });

  it('closes a job after 30 days, audits it and emails once', async () => {
    const t = build({
      jobs: [waitingJob(31, 'AWAITING_ACCESS', 20)],
      jobStatus: 'CANCELED',
    });
    const res = await t.service.runSweep(payload, NOW);
    expect(t.tx.service_jobs.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'j1',
        status: { in: ['AWAITING_ACCESS', 'AWAITING_CUSTOMER'] },
      },
      data: { status: 'CANCELED' },
    });
    expect(t.tx.audit_logs.create).toHaveBeenCalledTimes(1);
    expect(t.email.sendEmail).toHaveBeenCalledTimes(1);
    expect(res.closed).toBe(1);
  });

  it('does not auto-close without a delivered reminder: it sends one first and waits', async () => {
    const t = build({ jobs: [waitingJob(31)], jobStatus: 'AWAITING_ACCESS' });
    const res = await t.service.runSweep(payload, NOW);
    expect(t.tx.service_jobs.updateMany).not.toHaveBeenCalled();
    expect(t.email.sendEmail).toHaveBeenCalledTimes(1);
    expect(res.closed).toBe(0);
  });

  it('does not close until the reminder has had its grace period', async () => {
    const t = build({ jobs: [waitingJob(31, 'AWAITING_ACCESS', 1)] });
    const res = await t.service.runSweep(payload, NOW);
    expect(t.tx.service_jobs.updateMany).not.toHaveBeenCalled();
    expect(res.closed).toBe(0);
  });

  it('alerts once for a paid job nobody started, and never repeats the alert', async () => {
    const queued = {
      id: 'j9',
      order_id: 'o9',
      status: 'QUEUED',
      created_at: daysAgo(2),
      started_at: null,
      updated_at: daysAgo(2),
      orders: { metadata: null },
    };
    const t = build({ jobs: [queued] });
    const res = await t.service.runSweep(payload, NOW);
    expect(res.overdue).toBe(1);
    expect(t.prisma.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'done_for_you.sla_not_started',
        entity_id: 'j9',
      }),
    });
    const again = build({ jobs: [queued], slaSeen: true });
    expect((await again.service.runSweep(payload, NOW)).overdue).toBe(0);
  });

  it('does not alert for a fresh QUEUED job or one in a waiting status', async () => {
    const fresh = {
      id: 'j8',
      order_id: 'o8',
      status: 'QUEUED',
      created_at: daysAgo(0),
      started_at: null,
      updated_at: daysAgo(0),
      orders: { metadata: null },
    };
    const t = build({ jobs: [fresh, waitingJob(2)] });
    expect((await t.service.runSweep(payload, NOW)).overdue).toBe(0);
  });

  it('cancels abandoned unpaid checkouts, audited, and leaves paid ones alone', async () => {
    const t = build({ abandoned: [{ id: 'o-old' }] });
    const res = await t.service.runSweep(payload, NOW);
    expect(res.abandoned).toBe(1);
    expect(t.prisma.orders.updateMany).toHaveBeenCalledWith({
      where: { id: 'o-old', status: 'PENDING' },
      data: { status: 'CANCELED' },
    });
    const raced = build({ abandoned: [{ id: 'o-paid' }] });
    raced.prisma.orders.updateMany.mockResolvedValue({ count: 0 });
    expect((await raced.service.runSweep(payload, NOW)).abandoned).toBe(0);
  });

  it('runs a follow-up scan that was never scheduled once it is due, and only through runFollowUp', async () => {
    const t = build({ followUpJobs: ['j-late'] });
    const run = jest
      .spyOn(t.service, 'runFollowUp')
      .mockResolvedValue({ outcome: 'completed' });
    const res = await t.service.runSweep(payload, NOW);
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: 'j-late' }),
    );
    expect(res.followUps).toBe(1);
  });

  it('counts a failing follow-up recovery without stopping the other steps', async () => {
    const t = build({ followUpJobs: ['j-late'], jobs: [waitingJob(6)] });
    jest
      .spyOn(t.service, 'runFollowUp')
      .mockRejectedValue(new Error('scan down'));
    const res = await t.service.runSweep(payload, NOW);
    expect(res.failed).toBe(1);
    expect(res.reminded).toBe(1);
  });

  it('does not close or email when the job moved on concurrently', async () => {
    const t = build({
      jobs: [waitingJob(31, 'AWAITING_ACCESS', 20)],
      closeCount: 0,
    });
    const res = await t.service.runSweep(payload, NOW);
    expect(t.tx.audit_logs.create).not.toHaveBeenCalled();
    expect(t.email.sendEmail).not.toHaveBeenCalled();
    expect(res.closed).toBe(0);
  });

  it('keeps going after one step fails', async () => {
    const t = build({ jobs: [waitingJob(6)] });
    t.prisma.$queryRaw.mockReset().mockRejectedValue(new Error('db'));
    const res = await t.service.runSweep(payload, NOW);
    expect(res.failed).toBe(3);
    expect(res.reminded).toBe(1);
  });
});
