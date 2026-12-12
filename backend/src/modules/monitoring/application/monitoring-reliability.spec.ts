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
