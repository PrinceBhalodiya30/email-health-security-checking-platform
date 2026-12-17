/* eslint-disable @typescript-eslint/no-unsafe-assignment -- jest asymmetric matchers are typed any */
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { ScanOrchestratorService } from '../../scanner/application/scan-orchestrator.service';
import { DoneForYouBackgroundService } from './done-for-you-background.service';
import { OrderMetadataWriter } from './order-metadata.writer';

const emailPayload = (kind: string, eventKey = 'k1') => ({
  orderId: 'ord-1',
  kind: kind as never,
  eventKey,
  correlationId: 'c',
  idempotencyKey: 'i',
  requestedAt: '2026-12-17T00:00:00Z',
});

function build(
  over: {
    order?: Record<string, unknown> | null;
    job?: Record<string, unknown> | null;
    delivery?: { accepted: boolean; status?: string };
    scanScore?: number | null;
    committed?: boolean;
    priorScan?: Record<string, unknown> | null;
  } = {},
) {
  const order =
    over.order === null
      ? null
      : {
          id: 'ord-1',
          status: 'PAID',
          customer_email: 'owner@shop.example',
          domain_name: 'shop.example',
          metadata: null,
          service_jobs: { status: 'AWAITING_ACCESS' },
          ...over.order,
        };
  const job =
    over.job === null
      ? null
      : {
          id: 'job-1',
          order_id: 'ord-1',
          user_id: 'u1',
          status: 'DONE',
          orders: { status: 'PAID', metadata: null },
          domains: {
            id: 'dom-1',
            name: 'shop.example',
            deleted_at: null,
            verified_at: new Date(),
          },
          scans_service_jobs_after_scan_idToscans: { score_total: 90 },
          ...over.job,
        };
  const prisma = {
    orders: {
      findUnique: jest.fn().mockResolvedValue(order),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        id: 'ord-1',
        customer_email: 'owner@shop.example',
        domain_name: 'shop.example',
        metadata: null,
      }),
    },
    service_jobs: { findUnique: jest.fn().mockResolvedValue(job) },
    scans: {
      create: jest.fn().mockResolvedValue({ id: 'scan-f' }),
      findUnique: jest.fn().mockResolvedValue(over.priorScan ?? null),
    },
  };
  const metadata = { mergeKey: jest.fn().mockResolvedValue(undefined) };
  const scanner = {
    runScan: jest.fn().mockResolvedValue({
      committed: over.committed ?? true,
      scores: {
        scoreTotal: over.scanScore === undefined ? 88 : over.scanScore,
      },
    }),
  };
  const email = {
    sendEmail: jest
      .fn()
      .mockResolvedValue(over.delivery ?? { accepted: true, status: 'SENT' }),
  };
  const config = {
    get: (_k: string, d: string) => d,
  } as unknown as ConfigService;
  const service = new DoneForYouBackgroundService(
    prisma as unknown as PrismaService,
    config,
    metadata as unknown as OrderMetadataWriter,
    scanner as unknown as ScanOrchestratorService,
    email,
  );
  return { service, prisma, metadata, scanner, email };
}

describe('DoneForYouBackgroundService.sendStatusEmail', () => {
  it('sends the email, links to the order, and records it as sent', async () => {
    const { service, email, metadata } = build();
    await expect(
      service.sendStatusEmail(emailPayload('AWAITING_ACCESS')),
    ).resolves.toEqual({ outcome: 'sent' });
    expect(email.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'owner@shop.example',
        textBody: expect.stringContaining('/dashboard/orders/ord-1'),
      }),
    );
    expect(metadata.mergeKey).toHaveBeenCalledWith('ord-1', 'notifications', {
      AWAITING_ACCESS: { key: 'k1', sentAt: expect.any(String) },
    });
  });

  it('does not send the same occurrence twice, but does send a later one', async () => {
    const sent = {
      metadata: { notifications: { AWAITING_ACCESS: { key: 'k1' } } },
    };
    const dup = build({ order: sent });
    await expect(
      dup.service.sendStatusEmail(emailPayload('AWAITING_ACCESS', 'k1')),
    ).resolves.toEqual({ outcome: 'skipped_already_sent' });
    expect(dup.email.sendEmail).not.toHaveBeenCalled();
    const later = build({ order: sent });
    await expect(
      later.service.sendStatusEmail(emailPayload('AWAITING_ACCESS', 'k2')),
    ).resolves.toEqual({ outcome: 'sent' });
  });

  it('skips when the job has moved on, the order is gone, unpaid, or has no recipient', async () => {
    const moved = build({ order: { service_jobs: { status: 'IN_PROGRESS' } } });
    await expect(
      moved.service.sendStatusEmail(emailPayload('AWAITING_ACCESS')),
    ).resolves.toEqual({ outcome: 'skipped_status_changed' });
    await expect(
      build({ order: null }).service.sendStatusEmail(emailPayload('DONE')),
    ).resolves.toEqual({ outcome: 'skipped_order_missing' });
    await expect(
      build({ order: { status: 'REFUNDED' } }).service.sendStatusEmail(
        emailPayload('ORDER_RECEIVED'),
      ),
    ).resolves.toEqual({ outcome: 'skipped_not_paid' });
    await expect(
      build({ order: { customer_email: '' } }).service.sendStatusEmail(
        emailPayload('DONE'),
      ),
    ).resolves.toEqual({ outcome: 'skipped_no_recipient' });
    expect(moved.email.sendEmail).not.toHaveBeenCalled();
  });

  it('throws (so the queue retries) and records nothing when delivery fails', async () => {
    const { service, metadata } = build({
      delivery: { accepted: false, status: 'FAILED' },
    });
    await expect(
      service.sendStatusEmail(emailPayload('AWAITING_ACCESS')),
    ).rejects.toThrow(/delivery failed/);
    expect(metadata.mergeKey).not.toHaveBeenCalled();
    const unconfigured = build({
      delivery: { accepted: true, status: 'NOT_CONFIGURED' },
    });
    await expect(
      unconfigured.service.sendStatusEmail(emailPayload('AWAITING_ACCESS')),
    ).rejects.toThrow();
  });
});

const followUp = {
  jobId: 'job-1',
  correlationId: 'c',
  idempotencyKey: 'i',
  requestedAt: 'x',
};

describe('DoneForYouBackgroundService.runFollowUp', () => {
  it('runs one scan, records the comparison and emails the result', async () => {
    const { service, scanner, metadata, email, prisma } = build({
      scanScore: 88,
    });
    await expect(service.runFollowUp(followUp)).resolves.toEqual({
      outcome: 'follow_up_complete',
    });
    expect(prisma.scans.create).toHaveBeenCalledTimes(1);
    expect(scanner.runScan).toHaveBeenCalledWith(
      expect.objectContaining({ scanId: 'scan-f', domain: 'shop.example' }),
    );
    expect(metadata.mergeKey).toHaveBeenCalledWith(
      'ord-1',
      'followUp',
      expect.objectContaining({
        status: 'COMPLETE',
        scanId: 'scan-f',
        afterScore: 90,
        followUpScore: 88,
        regressed: false,
      }),
    );
    expect(email.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: expect.stringContaining('Follow-up scan'),
      }),
    );
  });

  it('flags a regression of 5 points or more', async () => {
    const { service, metadata } = build({ scanScore: 70 });
    await service.runFollowUp(followUp);
    expect(metadata.mergeKey).toHaveBeenCalledWith(
      'ord-1',
      'followUp',
      expect.objectContaining({ regressed: true }),
    );
  });

  it('records FAILED instead of inventing a score when the scan has none', async () => {
    const { service, metadata } = build({ scanScore: null });
    await expect(service.runFollowUp(followUp)).resolves.toEqual({
      outcome: 'follow_up_no_score',
    });
    expect(metadata.mergeKey).toHaveBeenCalledWith(
      'ord-1',
      'followUp',
      expect.objectContaining({ status: 'FAILED', followUpScore: null }),
    );
  });

  it('is idempotent: finished, refunded, not-done and removed-domain jobs do not scan', async () => {
    const done = build({
      job: {
        orders: {
          status: 'PAID',
          metadata: { followUp: { status: 'COMPLETE' } },
        },
      },
    });
    await expect(done.service.runFollowUp(followUp)).resolves.toEqual({
      outcome: 'skipped_already_handled',
    });
    const refunded = build({
      job: { orders: { status: 'REFUNDED', metadata: null } },
    });
    await expect(refunded.service.runFollowUp(followUp)).resolves.toEqual({
      outcome: 'skipped_refunded',
    });
    const notDone = build({ job: { status: 'IN_PROGRESS' } });
    await expect(notDone.service.runFollowUp(followUp)).resolves.toEqual({
      outcome: 'skipped_not_done',
    });
    const gone = build({
      job: {
        domains: {
          id: 'd',
          name: 'x',
          deleted_at: new Date(),
          verified_at: null,
        },
      },
    });
    await expect(gone.service.runFollowUp(followUp)).resolves.toEqual({
      outcome: 'skipped_domain_unavailable',
    });
    for (const b of [done, refunded, notDone, gone])
      expect(b.scanner.runScan).not.toHaveBeenCalled();
  });

  it('reuses a scan a previous attempt already finished instead of scanning twice', async () => {
    const { service, scanner, prisma } = build({
      job: {
        orders: {
          status: 'PAID',
          metadata: { followUp: { status: 'RUNNING', scanId: 'scan-prev' } },
        },
      },
      priorScan: { status: 'COMPLETE', score_total: 86 },
    });
    await expect(service.runFollowUp(followUp)).resolves.toEqual({
      outcome: 'follow_up_complete',
    });
    expect(scanner.runScan).not.toHaveBeenCalled();
    expect(prisma.scans.create).not.toHaveBeenCalled();
  });

  it('throws when the scan is fenced out so the queue retries', async () => {
    await expect(
      build({ committed: false }).service.runFollowUp(followUp),
    ).rejects.toThrow(/not committed/);
  });
});
