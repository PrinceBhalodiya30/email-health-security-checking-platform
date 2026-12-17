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
    jobs?: Record<string, unknown>[];
    orderMeta?: unknown;
    jobStatus?: string;
    accepted?: boolean;
    closeCount?: number;
  } = {},
) {
  const queryRaw = jest
    .fn()
    .mockResolvedValueOnce((opts.retryOrders ?? []).map((id) => ({ id })))
    .mockResolvedValueOnce((opts.recoverOrders ?? []).map((id) => ({ id })));
  const tx = {
    service_jobs: {
      updateMany: jest.fn().mockResolvedValue({ count: opts.closeCount ?? 1 }),
    },
    audit_logs: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $queryRaw: queryRaw,
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    orders: {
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
const waitingJob = (days: number, status = 'AWAITING_ACCESS') => ({
  id: 'j1',
  order_id: 'o1',
  status,
  updated_at: daysAgo(days),
  orders: { metadata: null },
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
    const t = build({ jobs: [waitingJob(31)], jobStatus: 'CANCELED' });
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

  it('does not close or email when the job moved on concurrently', async () => {
    const t = build({ jobs: [waitingJob(31)], closeCount: 0 });
    const res = await t.service.runSweep(payload, NOW);
    expect(t.tx.audit_logs.create).not.toHaveBeenCalled();
    expect(t.email.sendEmail).not.toHaveBeenCalled();
    expect(res.closed).toBe(0);
  });

  it('keeps going after one step fails', async () => {
    const t = build({ jobs: [waitingJob(6)] });
    t.prisma.$queryRaw.mockReset().mockRejectedValue(new Error('db'));
    const res = await t.service.runSweep(payload, NOW);
    expect(res.failed).toBe(2);
    expect(res.reminded).toBe(1);
  });
});
