import { Job, Queue, UnrecoverableError } from 'bullmq';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { RedisService } from '../../../infrastructure/redis/redis.service';
import { MONITORING_JOBS } from '../../../infrastructure/queue/queue.constants';
import { RunMonitoringDomainPayload } from '../../../infrastructure/queue/queue.types';
import { MonitoringProcessor } from '../../../worker/processors/monitoring.processor';
import { DomainVerificationService } from '../../domains/application/domain-verification.service';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { ScanOrchestratorService } from '../../scanner/application/scan-orchestrator.service';
import { MonitoringChangeDetectorService } from './monitoring-change-detector.service';
import { MonitoringService } from './monitoring.service';

/** Jest asymmetric matchers are typed `any`; keep nested ones `unknown`. */
const asMatcher = (matcher: unknown): unknown => matcher;

function buildService(
  overrides: {
    prisma?: unknown;
    queue?: unknown;
    redis?: unknown;
  } = {},
) {
  return new MonitoringService(
    (overrides.prisma ?? {}) as PrismaService,
    {} as DomainVerificationService,
    new MonitoringChangeDetectorService(),
    {} as ScanOrchestratorService,
    {} as NotificationsService,
    (overrides.queue ?? {}) as Queue<RunMonitoringDomainPayload>,
    undefined,
    overrides.redis as RedisService | undefined,
  );
}

describe('monitoring reliability', () => {
  describe('tick re-enqueue after a finished job', () => {
    const due = {
      id: 'mon-1',
      domain_id: 'dom-1',
      user_id: 'user-1',
      name: 'shop.example.com',
      next_scan_at: new Date('2026-12-01T00:00:00Z'),
    };

    it.each(['failed', 'completed'])(
      'removes a stale %s job with the same id before adding',
      async (state) => {
        const remove = jest.fn().mockResolvedValue(undefined);
        const add = jest.fn().mockResolvedValue({});
        const getJob = jest
          .fn()
          .mockResolvedValue({ getState: () => state, remove });
        const service = buildService({
          prisma: {
            monitoring_domains: {
              findMany: jest.fn().mockResolvedValue([due]),
            },
          },
          queue: { add, getJob },
        });

        const queued = await service.enqueueDueMonitoringScans();

        expect(queued).toBe(1);
        expect(remove).toHaveBeenCalledTimes(1);
        expect(remove.mock.invocationCallOrder[0]).toBeLessThan(
          add.mock.invocationCallOrder[0],
        );
      },
    );

    it('never selects domains whose workspace was deleted', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const service = buildService({
        prisma: { monitoring_domains: { findMany } },
        queue: { add: jest.fn() },
      });

      await service.enqueueDueMonitoringScans();

      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: asMatcher(
            expect.objectContaining({
              domains_monitoring_domains_domain_idTodomains: asMatcher(
                expect.objectContaining({
                  deleted_at: null,
                  OR: [
                    { workspace_id: null },
                    { workspaces: { deleted_at: null } },
                  ],
                }),
              ),
            }),
          ),
        }),
      );
    });

    it('does not remove a job that is still waiting or active', async () => {
      const remove = jest.fn();
      const service = buildService({
        prisma: {
          monitoring_domains: { findMany: jest.fn().mockResolvedValue([due]) },
        },
        queue: {
          add: jest.fn().mockResolvedValue({}),
          getJob: jest
            .fn()
            .mockResolvedValue({ getState: () => 'active', remove }),
        },
      });

      await service.enqueueDueMonitoringScans();

      expect(remove).not.toHaveBeenCalled();
    });
  });

  describe('recordRunFailure', () => {
    it('increments failures and moves next_scan_at forward by the interval', async () => {
      const update = jest.fn().mockReturnValue('update-op');
      const updateMany = jest.fn().mockReturnValue('scan-op');
      const prisma = {
        monitoring_domains: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'mon-1',
            domain_id: 'dom-1',
            active: true,
            status: 'ACTIVE',
            interval_hours: 12,
            consecutive_failures: 2,
          }),
          update,
        },
        scans: { updateMany },
        $transaction: jest.fn().mockResolvedValue([]),
      };
      const before = Date.now();

      await buildService({ prisma }).recordRunFailure('mon-1', 'boom');

      const data = (
        update.mock.calls as Array<
          [
            {
              data: {
                consecutive_failures: number;
                next_scan_at: Date;
                status: string;
              };
            },
          ]
        >
      )[0][0].data;
      expect(data.consecutive_failures).toBe(3);
      expect(data.status).toBe('FAILED');
      expect(data.next_scan_at.getTime()).toBeGreaterThanOrEqual(
        before + 12 * 3600 * 1000,
      );
      expect(updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { domain_id: 'dom-1', source: 'MONITOR', status: 'RUNNING' },
        }),
      );
    });

    it('leaves paused monitors untouched', async () => {
      const prisma = {
        monitoring_domains: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'mon-1',
            active: false,
            status: 'PAUSED',
          }),
        },
        $transaction: jest.fn(),
      };

      await buildService({ prisma }).recordRunFailure('mon-1', 'boom');

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('domain lock', () => {
    it('fails closed (throws) when Redis is unavailable instead of running unlocked', async () => {
      const redis = {
        getClient: () => ({
          set: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
        }),
      };
      const findUnique = jest.fn();
      const service = buildService({
        prisma: { monitoring_domains: { findUnique } },
        redis,
      });

      await expect(service.executeMonitoringRun('mon-1')).rejects.toThrow(
        'Monitoring lock unavailable',
      );
      expect(findUnique).not.toHaveBeenCalled();
    });

    it('holds the lock longer than the job timeout', async () => {
      const set = jest.fn().mockResolvedValue(null);
      const service = buildService({ redis: { getClient: () => ({ set }) } });

      const res = await service.executeMonitoringRun('mon-1');

      expect(res.outcome).toBe('skipped_concurrent_lock');
      const ttl = (set.mock.calls as unknown[][])[0][3] as number;
      expect(ttl).toBeGreaterThan(120_000);
    });
  });

  describe('overdue monitors are queued immediately', () => {
    const baseMonitor = {
      id: 'mon-1',
      domain_id: 'dom-1',
      user_id: 'user-1',
      name: 'shop.example.com',
      active: true,
      status: 'ACTIVE',
      interval_hours: 24,
      baseline_scan_id: 'scan-0',
      consecutive_failures: 0,
      current_score: 84,
      current_grade: 'B',
      last_state: 'HEALTHY',
      last_scanned_at: new Date(Date.now() - 20 * 3600 * 1000),
      next_scan_at: new Date(Date.now() + 4 * 3600 * 1000),
    };

    function scheduleService(
      existing: typeof baseMonitor,
      updated: typeof baseMonitor,
      add: jest.Mock,
    ) {
      const prisma = {
        domains: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'dom-1',
            name: 'shop.example.com',
            user_id: 'user-1',
            deleted_at: null,
          }),
        },
        monitoring_domains: {
          findFirst: jest.fn().mockResolvedValue(existing),
          update: jest.fn().mockResolvedValue(updated),
        },
        audit_logs: { create: jest.fn().mockResolvedValue({}) },
      };
      const service = new MonitoringService(
        prisma as unknown as PrismaService,
        {
          assertDomainVerified: jest.fn().mockResolvedValue(undefined),
        } as unknown as DomainVerificationService,
        new MonitoringChangeDetectorService(),
        {} as ScanOrchestratorService,
        {} as NotificationsService,
        {
          add,
          getJob: jest.fn(),
        } as unknown as Queue<RunMonitoringDomainPayload>,
      );
      return service;
    }

    it('enqueues a run when a schedule change makes next_scan_at due', async () => {
      const add = jest.fn().mockResolvedValue({});
      const overdue = {
        ...baseMonitor,
        interval_hours: 6,
        next_scan_at: new Date(),
      };
      const service = scheduleService(baseMonitor, overdue, add);

      await service.updateMonitoringSchedule('dom-1', 'user-1', 6);

      expect(add).toHaveBeenCalledTimes(1);
      expect((add.mock.calls[0] as unknown[])[0]).toBe(
        MONITORING_JOBS.RUN_DOMAIN_CHECK,
      );
    });

    it('does not enqueue when the next run is still in the future', async () => {
      const add = jest.fn().mockResolvedValue({});
      const service = scheduleService(baseMonitor, baseMonitor, add);

      await service.updateMonitoringSchedule('dom-1', 'user-1', 24);

      expect(add).not.toHaveBeenCalled();
    });

    it('does not enqueue for a paused monitor', async () => {
      const add = jest.fn().mockResolvedValue({});
      const paused = {
        ...baseMonitor,
        active: false,
        status: 'PAUSED',
        next_scan_at: new Date(),
      };
      const service = scheduleService(paused, paused, add);

      await service.updateMonitoringSchedule('dom-1', 'user-1', 6);

      expect(add).not.toHaveBeenCalled();
    });

    it('still returns the updated schedule when enqueueing fails', async () => {
      const add = jest.fn().mockRejectedValue(new Error('redis down'));
      const overdue = {
        ...baseMonitor,
        interval_hours: 6,
        next_scan_at: new Date(),
      };
      const service = scheduleService(baseMonitor, overdue, add);

      await expect(
        service.updateMonitoringSchedule('dom-1', 'user-1', 6),
      ).resolves.toEqual(expect.objectContaining({ intervalHours: 6 }));
    });
  });

  describe('stale run recovery', () => {
    it('fails stale scans, releases the domain lock and re-enqueues the monitor', async () => {
      const del = jest.fn().mockResolvedValue(1);
      const add = jest.fn().mockResolvedValue({});
      const monitor = {
        id: 'mon-1',
        domain_id: 'dom-1',
        user_id: 'user-1',
        name: 'shop.example.com',
        active: true,
        status: 'ACTIVE',
        next_scan_at: new Date('2026-12-12T08:24:14Z'),
      };
      const updateMany = jest.fn().mockResolvedValue({ count: 1 });
      const service = buildService({
        prisma: {
          scans: {
            findMany: jest
              .fn()
              .mockResolvedValue([{ id: 'scan-1', domain_id: 'dom-1' }]),
            updateMany,
          },
          monitoring_domains: {
            findMany: jest.fn().mockResolvedValue([monitor]),
          },
        },
        queue: { add, getJob: jest.fn() },
        redis: { getClient: () => ({ del }) },
      });

      const recovered = await service.recoverStaleMonitoringRuns();

      expect(recovered).toBe(1);
      expect(updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: asMatcher(expect.objectContaining({ status: 'FAILED' })),
        }),
      );
      expect(del).toHaveBeenCalledWith('lock:monitoring:domain:mon-1');
      expect(add).toHaveBeenCalledTimes(1);
    });

    it('does nothing further when no stale scans exist', async () => {
      const add = jest.fn();
      const updateMany = jest.fn();
      const service = buildService({
        prisma: {
          scans: { findMany: jest.fn().mockResolvedValue([]), updateMany },
        },
        queue: { add },
      });

      await expect(service.recoverStaleMonitoringRuns()).resolves.toBe(0);
      expect(updateMany).not.toHaveBeenCalled();
      expect(add).not.toHaveBeenCalled();
    });
  });

  describe('processor failure handling', () => {
    const makeJob = (attemptsMade: number, attempts = 3) =>
      ({
        name: MONITORING_JOBS.RUN_DOMAIN_CHECK,
        id: 'job-1',
        attemptsMade,
        opts: { attempts },
        data: {
          correlationId: 'c',
          idempotencyKey: 'k',
          monitoringDomainId: 'mon-1',
          domain: 'shop.example.com',
        },
      }) as unknown as Job;

    it('records the failure on the final attempt and rethrows', async () => {
      const recordRunFailure = jest.fn().mockResolvedValue(undefined);
      const processor = new MonitoringProcessor({
        executeMonitoringRun: jest
          .fn()
          .mockRejectedValue(new Error('dns down')),
        recordRunFailure,
      } as unknown as MonitoringService);

      await expect(processor.process(makeJob(2))).rejects.toThrow('dns down');
      expect(recordRunFailure).toHaveBeenCalledWith('mon-1', 'dns down');
    });

    it('does not record a failure while retries remain', async () => {
      const recordRunFailure = jest.fn();
      const processor = new MonitoringProcessor({
        executeMonitoringRun: jest
          .fn()
          .mockRejectedValue(new Error('dns down')),
        recordRunFailure,
      } as unknown as MonitoringService);

      await expect(processor.process(makeJob(0))).rejects.toThrow('dns down');
      expect(recordRunFailure).not.toHaveBeenCalled();
    });

    it('records immediately for permanent (unrecoverable) errors', async () => {
      const recordRunFailure = jest.fn().mockResolvedValue(undefined);
      const processor = new MonitoringProcessor({
        executeMonitoringRun: jest
          .fn()
          .mockRejectedValue(new UnrecoverableError('bad')),
        recordRunFailure,
      } as unknown as MonitoringService);

      await expect(processor.process(makeJob(0))).rejects.toThrow('bad');
      expect(recordRunFailure).toHaveBeenCalledTimes(1);
    });
  });
});
