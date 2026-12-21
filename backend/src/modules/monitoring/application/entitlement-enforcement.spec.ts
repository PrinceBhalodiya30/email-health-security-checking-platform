/* eslint-disable @typescript-eslint/no-unsafe-member-access -- jest mock doubles asserted by reference */
import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { RunMonitoringDomainPayload } from '../../../infrastructure/queue/queue.types';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { DomainVerificationService } from '../../domains/application/domain-verification.service';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { ScanOrchestratorService } from '../../scanner/application/scan-orchestrator.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { LookalikeMonitorService } from './lookalike-monitor.service';
import { MonitoringChangeDetectorService } from './monitoring-change-detector.service';
import { MonitoringService } from './monitoring.service';

/**
 * Recurring paid work must be gated at EVERY entry point, not only at HTTP: enabling/resuming,
 * the scheduler tick, the queued job at run time, and lookalike sweeps. These tests use the REAL
 * EntitlementsService over a mocked database so plan logic is exercised end to end.
 */
const PROTECT_ROW = {
  id: 'plan-protect',
  code: 'PROTECT',
  max_domains: 25,
  features: {
    scheduledMonitoring: true,
    continuousDmarc: true,
    lookalikeMonitoring: true,
    alerts: true,
  },
};
const FREE_ROW = {
  id: 'plan-free',
  code: 'FREE',
  max_domains: 25,
  features: {},
};
const future = new Date(Date.now() + 10 * 86_400_000);
const activeSub = (over: Record<string, unknown> = {}) => ({
  id: 'sub-1',
  workspace_id: 'ws-1',
  plan_id: 'plan-protect',
  status: 'ACTIVE',
  domain_count: 2,
  current_period_end: future,
  cancel_at_period_end: false,
  canceled_at: null,
  created_at: new Date(),
  ...over,
});

function entitlementsFor(
  subs: Array<Record<string, unknown>>,
  protectedCount = 0,
  domainOk = true,
) {
  const prisma = {
    plans: {
      findUnique: jest.fn().mockResolvedValue(FREE_ROW),
      findMany: jest.fn().mockResolvedValue([PROTECT_ROW]),
    },
    subscriptions: { findMany: jest.fn().mockResolvedValue(subs) },
    domains: {
      findFirst: jest.fn().mockResolvedValue(domainOk ? { id: 'dom-1' } : null),
      count: jest.fn().mockResolvedValue(0),
      findUnique: jest.fn().mockResolvedValue({ workspace_id: 'ws-1' }),
    },
    monitoring_domains: {
      count: jest.fn().mockResolvedValue(protectedCount),
      findFirst: jest.fn().mockResolvedValue(null),
    },
  } as unknown as PrismaService;
  const config = {
    get: jest.fn((_k: string, d: unknown) => d),
  } as unknown as ConfigService;
  return new EntitlementsService(prisma, {} as WorkspaceAccessService, config);
}

function monitoringService(
  prisma: unknown,
  entitlements: EntitlementsService,
  queue: unknown = { add: jest.fn(), getJob: jest.fn() },
) {
  const workspaceAccess = {
    getWorkspaceIdForDomain: jest.fn().mockResolvedValue('ws-1'),
    assertMembership: jest.fn().mockResolvedValue({ role: 'ADMIN' }),
    assertCanOperate: jest.fn(),
  } as unknown as WorkspaceAccessService;
  return new MonitoringService(
    prisma as PrismaService,
    {
      assertDomainVerified: jest.fn().mockResolvedValue(undefined),
    } as unknown as DomainVerificationService,
    new MonitoringChangeDetectorService(),
    {} as ScanOrchestratorService,
    {} as NotificationsService,
    queue as Queue<RunMonitoringDomainPayload>,
    undefined,
    undefined,
    workspaceAccess,
    entitlements,
  );
}

const domainRow = {
  id: 'dom-1',
  name: 'shop.example.com',
  workspace_id: 'ws-1',
  deleted_at: null,
  verified_at: new Date(),
};

describe('Protect enforcement: monitoring', () => {
  describe('enableMonitoring / resume', () => {
    const basePrisma = () => ({
      domains: { findFirst: jest.fn().mockResolvedValue(domainRow) },
      monitoring_domains: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 'mon-1',
          domain_id: 'dom-1',
          user_id: 'u1',
          name: domainRow.name,
          active: true,
          status: 'PENDING_INITIAL_SCAN',
          interval_hours: 24,
          next_scan_at: new Date(),
          subscription_id: 'sub-1',
        }),
        update: jest.fn(),
      },
      audit_logs: { create: jest.fn().mockResolvedValue({}) },
    });

    it('a Free workspace cannot enable monitoring: 402 PROTECT_REQUIRED and nothing is created', async () => {
      const prisma = basePrisma();
      const service = monitoringService(prisma, entitlementsFor([]));
      const error = await service
        .enableMonitoring('dom-1', 'u1')
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(402);
      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'PROTECT_REQUIRED',
      });
      expect(prisma.monitoring_domains.create).not.toHaveBeenCalled();
    });

    it('a canceled subscription is treated as Free', async () => {
      const prisma = basePrisma();
      const service = monitoringService(
        prisma,
        entitlementsFor([
          activeSub({ status: 'CANCELED', canceled_at: new Date() }),
        ]),
      );
      await expect(
        service.enableMonitoring('dom-1', 'u1'),
      ).rejects.toMatchObject({ status: 402 });
    });

    it('Protect with a free slot attaches the workspace subscription to the monitor', async () => {
      const prisma = basePrisma();
      const service = monitoringService(
        prisma,
        entitlementsFor([activeSub()], 1),
      );
      await service.enableMonitoring('dom-1', 'u1');
      expect(prisma.monitoring_domains.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          subscription_id: 'sub-1',
          workspace_id: 'ws-1',
          domain_id: 'dom-1',
        }) as unknown,
      });
    });

    it('no free protected-domain slot => 402 NO_PROTECTED_CAPACITY', async () => {
      const prisma = basePrisma();
      const service = monitoringService(
        prisma,
        entitlementsFor([activeSub()], 2),
      );
      await expect(
        service.enableMonitoring('dom-1', 'u1'),
      ).rejects.toMatchObject({
        status: 402,
        response: expect.objectContaining({
          code: 'NO_PROTECTED_CAPACITY',
        }) as unknown,
      });
    });

    it('a domain that is not verified/in this workspace cannot be protected', async () => {
      const prisma = basePrisma();
      const service = monitoringService(
        prisma,
        entitlementsFor([activeSub()], 0, false),
      );
      await expect(
        service.enableMonitoring('dom-1', 'u1'),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'DOMAIN_NOT_ELIGIBLE',
        }) as unknown,
      });
    });

    it('resuming a paused monitor needs the same entitlement', async () => {
      const prisma = {
        ...basePrisma(),
        monitoring_domains: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'mon-1',
            domain_id: 'dom-1',
            baseline_scan_id: null,
            interval_hours: 24,
            next_scan_at: null,
          }),
          update: jest.fn(),
        },
      };
      const service = monitoringService(prisma, entitlementsFor([]));
      await expect(
        service.pauseOrResumeMonitoring('dom-1', 'u1', true),
      ).rejects.toMatchObject({ status: 402 });
      expect(prisma.monitoring_domains.update).not.toHaveBeenCalled();
    });
  });

  describe('scheduler tick', () => {
    const monitor = (
      id: string,
      sub: string | null,
      ws: string | null = 'ws-1',
    ) => ({
      id,
      domain_id: `d-${id}`,
      user_id: 'u1',
      name: `${id}.example.com`,
      workspace_id: ws,
      subscription_id: sub,
      next_scan_at: new Date('2026-12-01T00:00:00Z'),
    });

    it('only enqueues monitors covered by their own live subscription (legacy, canceled, foreign ones are skipped)', async () => {
      const add = jest.fn().mockResolvedValue({});
      const prisma = {
        monitoring_domains: {
          findMany: jest
            .fn()
            .mockResolvedValue([
              monitor('paid', 'sub-1'),
              monitor('legacy', null),
              monitor('foreign-sub', 'sub-x'),
              monitor('other-ws', 'sub-1', 'ws-2'),
            ]),
        },
      };
      const service = monitoringService(
        prisma,
        entitlementsFor([activeSub()]),
        { add, getJob: jest.fn().mockResolvedValue(null) },
      );
      const queued = await service.enqueueDueMonitoringScans(25);
      expect(queued).toBe(1);
      expect(
        (add.mock.calls[0][1] as { monitoringDomainId: string })
          .monitoringDomainId,
      ).toBe('paid');
    });

    it('queries only monitors with a live-state subscription so unpaid rows never crowd out paid ones', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const service = monitoringService(
        { monitoring_domains: { findMany } },
        entitlementsFor([]),
      );
      await service.enqueueDueMonitoringScans(25);
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            // Grace-aware pre-filter: only live states, expired-grace rows excluded in SQL.
            subscriptions: {
              OR: expect.arrayContaining([
                expect.objectContaining({
                  status: { in: ['ACTIVE', 'TRIALING'] },
                }),
                expect.objectContaining({ status: 'PAST_DUE' }),
              ]) as unknown,
            },
          }) as unknown,
        }),
      );
    });

    it('past_due beyond grace is not scheduled', async () => {
      const add = jest.fn();
      const old = new Date(Date.now() - 30 * 86_400_000);
      const prisma = {
        monitoring_domains: {
          findMany: jest.fn().mockResolvedValue([monitor('late', 'sub-1')]),
        },
      };
      const service = monitoringService(
        prisma,
        entitlementsFor([
          activeSub({ status: 'PAST_DUE', current_period_end: old }),
        ]),
        { add, getJob: jest.fn() },
      );
      expect(await service.enqueueDueMonitoringScans(25)).toBe(0);
      expect(add).not.toHaveBeenCalled();
    });
  });

  describe('queued job at run time (stale jobs after cancellation)', () => {
    const runningMonitor = (sub: string | null) => ({
      id: 'mon-1',
      active: true,
      status: 'ACTIVE',
      domain_id: 'dom-1',
      user_id: 'u1',
      name: 'shop.example.com',
      workspace_id: 'ws-1',
      subscription_id: sub,
      domains_monitoring_domains_domain_idTodomains: {
        deleted_at: null,
        verified_at: new Date(),
      },
    });

    it('a job queued before cancellation does not scan', async () => {
      const scansCreate = jest.fn();
      const prisma = {
        monitoring_domains: {
          findUnique: jest.fn().mockResolvedValue(runningMonitor('sub-1')),
        },
        scans: { create: scansCreate },
      };
      const canceled = entitlementsFor([
        activeSub({ status: 'CANCELED', canceled_at: new Date() }),
      ]);
      const res = await monitoringService(
        prisma,
        canceled,
      ).executeMonitoringRun('mon-1');
      expect(res.outcome).toBe('skipped_not_entitled');
      expect(scansCreate).not.toHaveBeenCalled();
    });

    it('a legacy monitor with no subscription never runs', async () => {
      const scansCreate = jest.fn();
      const prisma = {
        monitoring_domains: {
          findUnique: jest.fn().mockResolvedValue(runningMonitor(null)),
        },
        scans: { create: scansCreate },
      };
      const res = await monitoringService(
        prisma,
        entitlementsFor([activeSub()]),
      ).executeMonitoringRun('mon-1');
      expect(res.outcome).toBe('skipped_not_entitled');
      expect(scansCreate).not.toHaveBeenCalled();
    });
  });

  describe('lookalike monitoring', () => {
    const lookalike = (
      prisma: unknown,
      entitlements: EntitlementsService,
      queue: unknown = { add: jest.fn().mockResolvedValue({}) },
    ) =>
      new LookalikeMonitorService(
        prisma as PrismaService,
        {} as never,
        {} as NotificationsService,
        queue as Queue,
        entitlements,
      );

    it('enqueueDue only queues entitled monitors', async () => {
      const add = jest.fn().mockResolvedValue({});
      const prisma = {
        monitoring_domains: {
          findMany: jest.fn().mockResolvedValue([
            {
              domain_id: 'd1',
              name: 'a.com',
              user_id: 'u',
              workspace_id: 'ws-1',
              subscription_id: 'sub-1',
            },
            {
              domain_id: 'd2',
              name: 'b.com',
              user_id: 'u',
              workspace_id: 'ws-1',
              subscription_id: null,
            },
          ]),
        },
        audit_logs: { findFirst: jest.fn().mockResolvedValue(null) },
      };
      const queued = await lookalike(prisma, entitlementsFor([activeSub()]), {
        add,
      }).enqueueDue(10);
      expect(queued).toBe(1);
      expect((add.mock.calls[0][1] as { domainId: string }).domainId).toBe(
        'd1',
      );
    });

    it('a queued sweep re-checks the entitlement and skips after cancellation', async () => {
      const prisma = {
        domains: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'd1',
            name: 'a.com',
            user_id: 'u',
            workspace_id: 'ws-1',
          }),
        },
        monitoring_domains: {
          findFirst: jest.fn().mockResolvedValue({
            workspace_id: 'ws-1',
            subscription_id: 'sub-1',
          }),
        },
      };
      const canceled = entitlementsFor([
        activeSub({ status: 'CANCELED', canceled_at: new Date() }),
      ]);
      const res = await lookalike(prisma, canceled).scanDomain('d1');
      expect(res.outcome).toBe('skipped_not_entitled');
    });
  });
});
