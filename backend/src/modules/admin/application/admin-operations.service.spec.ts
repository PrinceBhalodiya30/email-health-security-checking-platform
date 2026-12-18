/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- jest asymmetric matchers are typed any */
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { NoopEmailAdapter } from '../../../infrastructure/email/noop-email.adapter';
import { UnconfiguredEmailAdapter } from '../../../infrastructure/email/unconfigured-email.adapter';
import { QueueHealthService } from '../../../infrastructure/queue/queue-health.service';
import { RedisService } from '../../../infrastructure/redis/redis.service';
import { DmarcService } from '../../dmarc/application/dmarc.service';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { AdminOperationsService } from './admin-operations.service';

const ACTOR = 'admin-1';

function build(overrides: Record<string, unknown> = {}) {
  const tx = {
    domains: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
    },
    monitoring_domains: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    audit_logs: { create: jest.fn() },
    hosted_dns_records: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    report_share_links: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    dns_fix_proposals: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    dmarc_reporting_addresses: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    cloudflare_connections: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const prisma = {
    domains: { findFirst: jest.fn(), count: jest.fn(), findMany: jest.fn() },
    scans: { findUnique: jest.fn(), updateMany: jest.fn() },
    audit_logs: { create: jest.fn() },
    notification_logs: {
      count: jest.fn(),
      findMany: jest.fn(),
      groupBy: jest.fn(),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    ...overrides,
  };
  const queue = { add: jest.fn() };
  const queueHealth = {
    retryFailedJob: jest.fn(),
    getAllQueuesHealth: jest.fn(),
  };
  const notifications = { retryNotificationLog: jest.fn() };
  const dmarc = { retryFailedImport: jest.fn() };
  const redis = { ping: jest.fn(), getClient: jest.fn() };
  const config = { get: jest.fn((_k: string, d?: unknown) => d) };
  const service = new AdminOperationsService(
    prisma as unknown as PrismaService,
    config as unknown as ConfigService,
    queueHealth as unknown as QueueHealthService,
    redis as unknown as RedisService,
    notifications as unknown as NotificationsService,
    dmarc as unknown as DmarcService,
    queue as never,
    new NoopEmailAdapter(),
  );
  return {
    service,
    prisma,
    tx,
    queue,
    queueHealth,
    notifications,
    dmarc,
    redis,
  };
}

describe('AdminOperationsService domains', () => {
  it('removes a domain, stops monitoring and writes an audit row', async () => {
    const { service, prisma, tx } = build();
    prisma.domains.findFirst.mockResolvedValue({
      id: 'd1',
      name: 'Shop.example.com',
      user_id: 'u1',
      verified_at: new Date(),
    });
    const res = await service.removeDomain('d1', ACTOR, {
      reason: 'phishing report',
      confirmDomain: 'shop.example.com',
    });
    expect(res).toEqual({ domainId: 'd1', removed: true });
    expect(tx.hosted_dns_records.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { domain_id: { in: ['d1'] }, disabled_at: null },
      }),
    );
    expect(tx.monitoring_domains.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          active: false,
          suspended_reason: 'ADMIN_REMOVED',
        }),
      }),
    );
    expect(tx.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actor_user_id: ACTOR,
        action: 'admin.domain_removed',
        entity_id: 'd1',
      }),
    });
  });

  it('refuses removal when the typed domain does not match, without writing', async () => {
    const { service, prisma } = build();
    prisma.domains.findFirst.mockResolvedValue({
      id: 'd1',
      name: 'shop.example.com',
      user_id: 'u1',
      verified_at: null,
    });
    await expect(
      service.removeDomain('d1', ACTOR, {
        reason: 'phishing report',
        confirmDomain: 'other.com',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('404s for a missing or already removed domain', async () => {
    const { service, prisma } = build();
    prisma.domains.findFirst.mockResolvedValue(null);
    await expect(
      service.suspendDomainMonitoring('d1', ACTOR, 'abuse report'),
    ).rejects.toThrow(NotFoundException);
  });

  it('resumes only admin-suspended monitors, clears the reason and audits', async () => {
    const { service, prisma, tx } = build();
    prisma.domains.findFirst.mockResolvedValue({ id: 'd1' });
    tx.monitoring_domains.findMany.mockResolvedValue([
      { id: 'm1', baseline_scan_id: 's1' },
      { id: 'm2', baseline_scan_id: null },
    ]);
    const res = await service.resumeDomainMonitoring(
      'd1',
      ACTOR,
      ' appeal accepted ',
    );
    expect(res).toEqual({ domainId: 'd1', monitorsResumed: 2 });
    expect(tx.monitoring_domains.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          domain_id: 'd1',
          active: false,
          suspended_reason: 'ADMIN_ABUSE',
        },
      }),
    );
    expect(tx.monitoring_domains.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          active: true,
          status: 'ACTIVE',
          suspended_at: null,
          suspended_reason: null,
        }),
      }),
    );
    expect(tx.monitoring_domains.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PENDING_INITIAL_SCAN' }),
      }),
    );
    expect(tx.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'admin.domain_monitoring_resumed',
        entity_type: 'domain',
        entity_id: 'd1',
      }),
    });
  });

  it('409s when nothing was admin-suspended (idempotent retry) and does not audit', async () => {
    const { service, prisma, tx } = build();
    prisma.domains.findFirst.mockResolvedValue({ id: 'd1' });
    tx.monitoring_domains.findMany.mockResolvedValue([]);
    await expect(
      service.resumeDomainMonitoring('d1', ACTOR, 'appeal accepted'),
    ).rejects.toThrow(ConflictException);
    expect(tx.monitoring_domains.updateMany).not.toHaveBeenCalled();
    expect(tx.audit_logs.create).not.toHaveBeenCalled();
  });

  it('404s on resume for a missing domain', async () => {
    const { service, prisma } = build();
    prisma.domains.findFirst.mockResolvedValue(null);
    await expect(
      service.resumeDomainMonitoring('d1', ACTOR, 'appeal accepted'),
    ).rejects.toThrow(NotFoundException);
  });

  it('revoking verification needs a verified domain, pauses monitoring and audits', async () => {
    const { service, prisma, tx } = build();
    prisma.domains.findFirst.mockResolvedValueOnce({
      id: 'd1',
      verified_at: null,
    });
    await expect(
      service.revokeDomainVerification('d1', ACTOR, 'abuse report'),
    ).rejects.toThrow(ConflictException);

    prisma.domains.findFirst.mockResolvedValueOnce({
      id: 'd1',
      verified_at: new Date(),
    });
    await service.revokeDomainVerification('d1', ACTOR, 'abuse report');
    expect(tx.domains.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ verified_at: null }),
      }),
    );
    expect(tx.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'admin.domain_verification_revoked',
      }),
    });
  });
});

describe('AdminOperationsService scan retry', () => {
  const failedScan = {
    id: 's1',
    status: 'FAILED',
    source: 'WEB',
    normalized_domain: 'example.com',
    correlation_id: null,
    expires_at: null,
  };

  it('re-queues a FAILED scan once with a unique job id and audits it', async () => {
    const { service, prisma, queue } = build();
    prisma.scans.findUnique.mockResolvedValue(failedScan);
    prisma.scans.updateMany.mockResolvedValue({ count: 1 });
    const res = await service.retryScan('s1', ACTOR, 'transient DNS outage');
    expect(res).toEqual({ scanId: 's1', status: 'QUEUED' });
    expect(prisma.scans.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 's1', status: 'FAILED' } }),
    );
    const [, payload, opts] = queue.add.mock.calls[0] as [
      string,
      { scanId: string },
      { jobId: string },
    ];
    expect(payload.scanId).toBe('s1');
    expect(opts.jobId).toMatch(/^public-scan-s1-retry-/);
    expect(prisma.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'admin.scan_retried' }),
    });
  });

  it.each([
    [{ ...failedScan, status: 'COMPLETE' }],
    [{ ...failedScan, source: 'MONITOR' }],
    [{ ...failedScan, expires_at: new Date(Date.now() - 1000) }],
  ])('rejects non-retryable scans %#', async (scan) => {
    const { service, prisma, queue } = build();
    prisma.scans.findUnique.mockResolvedValue(scan);
    await expect(service.retryScan('s1', ACTOR)).rejects.toThrow(
      ConflictException,
    );
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('does not enqueue twice when another admin already claimed the retry', async () => {
    const { service, prisma, queue } = build();
    prisma.scans.findUnique.mockResolvedValue(failedScan);
    prisma.scans.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.retryScan('s1', ACTOR)).rejects.toThrow(
      ConflictException,
    );
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('restores FAILED and reports 503 when the queue is down', async () => {
    const { service, prisma, queue } = build();
    prisma.scans.findUnique.mockResolvedValue(failedScan);
    prisma.scans.updateMany.mockResolvedValue({ count: 1 });
    queue.add.mockRejectedValue(new Error('redis down'));
    await expect(service.retryScan('s1', ACTOR)).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(prisma.scans.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED' }),
      }),
    );
    expect(prisma.audit_logs.create).not.toHaveBeenCalled();
  });
});

describe('AdminOperationsService retries and delivery logs', () => {
  it('audits queue job, notification and DMARC retries', async () => {
    const { service, prisma, queueHealth, notifications, dmarc } = build();
    queueHealth.retryFailedJob.mockResolvedValue({
      queueName: 'monitoring',
      jobId: '9',
      name: 'tick',
    });
    notifications.retryNotificationLog.mockResolvedValue({
      id: 'n1',
      channel: 'EMAIL',
      status: 'QUEUED',
    });
    dmarc.retryFailedImport.mockResolvedValue({
      importId: 'i1',
      status: 'QUEUED',
      enqueued: true,
    });

    await service.retryQueueJob('monitoring', '9', ACTOR);
    await service.retryNotification('n1', ACTOR);
    await service.retryDmarcImport('i1', ACTOR);

    const actions = prisma.audit_logs.create.mock.calls.map(
      (c) => (c[0] as { data: { action: string } }).data.action,
    );
    expect(actions).toEqual([
      'admin.queue_job_retried',
      'admin.notification_retried',
      'admin.dmarc_import_retried',
    ]);
  });

  it('does not audit a retry that the underlying service rejected', async () => {
    const { service, prisma, notifications } = build();
    notifications.retryNotificationLog.mockRejectedValue(
      new ConflictException('not failed'),
    );
    await expect(service.retryNotification('n1', ACTOR)).rejects.toThrow(
      ConflictException,
    );
    expect(prisma.audit_logs.create).not.toHaveBeenCalled();
  });

  it('shows email only for EMAIL logs and marks only FAILED as retryable', async () => {
    const { service, prisma } = build();
    prisma.notification_logs.count.mockResolvedValue(2);
    prisma.notification_logs.groupBy.mockResolvedValue([
      { status: 'FAILED', _count: { _all: 1 } },
    ]);
    const row = (id: string, channel: string, status: string) => ({
      id,
      channel,
      status,
      template: 't',
      subject: 's',
      error: null,
      sent_at: null,
      created_at: new Date(),
      alert_id: null,
      user_id: null,
      email: 'dest@example.com',
    });
    prisma.notification_logs.findMany.mockResolvedValue([
      row('a', 'EMAIL', 'FAILED'),
      row('b', 'OTHER', 'SENT'),
    ]);
    const out = await service.listNotificationLogs({
      page: 1,
      limit: 20,
    });
    expect(out.items[0]).toMatchObject({
      recipient: 'dest@example.com',
      retryable: true,
    });
    expect(out.items[1]).toMatchObject({ recipient: null, retryable: false });
    expect(out.byStatus).toEqual({ FAILED: 1 });
  });
});

describe('AdminOperationsService system health', () => {
  it('reports live and dead workers from heartbeat keys', async () => {
    const { service, redis, queueHealth } = build();
    const fresh = new Date().toISOString();
    const stale = new Date(Date.now() - 5 * 60_000).toISOString();
    redis.ping.mockResolvedValue(true);
    redis.getClient.mockReturnValue({
      scan: jest
        .fn()
        .mockResolvedValue(['0', ['worker:heartbeat:a', 'worker:heartbeat:b']]),
      mget: jest
        .fn()
        .mockResolvedValue([
          JSON.stringify({ id: 'a', lastHeartbeatAt: fresh, pid: 1 }),
          JSON.stringify({ id: 'b', lastHeartbeatAt: stale, pid: 2 }),
        ]),
    });
    queueHealth.getAllQueuesHealth.mockResolvedValue({
      redisConnected: true,
      queues: [
        {
          queueName: 'monitoring',
          counts: { failed: 2 },
          isPaused: false,
          oldestWaitingAgeMs: null,
          schedulers: [
            {
              id: 's',
              name: 'tick',
              everyMs: 60000,
              pattern: null,
              nextRunAt: null,
            },
          ],
          recentFailedJobs: [],
        },
      ],
    });
    const health = await service.getSystemHealth();
    expect(health.workers).toMatchObject({ alive: 1, total: 2 });
    expect(health.schedulers).toHaveLength(1);
    expect(health.redis.connected).toBe(true);
    expect(health.problems.join(' ')).toContain('failed queue job');
  });

  it('is DEGRADED when Redis is down and never claims workers are alive', async () => {
    const { service, redis } = build();
    redis.ping.mockResolvedValue(false);
    const health = await service.getSystemHealth();
    expect(health.status).toBe('DEGRADED');
    expect(health.workers.alive).toBe(0);
  });

  it('reports the email provider honestly and exposes no secrets', () => {
    const { service } = build();
    expect(service.getEmailProviderStatus()).toMatchObject({
      provider: 'noop',
      configured: false,
    });
    const unconfigured = new AdminOperationsService(
      {} as never,
      { get: jest.fn() } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      new UnconfiguredEmailAdapter(),
    );
    const status = unconfigured.getEmailProviderStatus();
    expect(status.configured).toBe(false);
    expect(JSON.stringify(status)).not.toMatch(/token|password|@/i);
  });
});
