import { ForbiddenException } from '@nestjs/common';
import { Queue } from 'bullmq';
import { RunMonitoringDomainPayload } from '../../../infrastructure/queue/queue.types';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { DomainVerificationService } from '../../domains/application/domain-verification.service';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { ScanOrchestratorService } from '../../scanner/application/scan-orchestrator.service';
import { CheckerResult } from '../../scanner/domain/scanner.types';
import { MonitoringChangeDetectorService } from './monitoring-change-detector.service';
import { extractNameservers, MonitoringService } from './monitoring.service';

/** Jest asymmetric matchers are typed `any`; keep them `unknown` when nested. */
const asMatcher = (matcher: unknown): unknown => matcher;

function makeCheckerResult(
  checkType: CheckerResult['checkType'],
  logicalStatus: CheckerResult['logicalStatus'],
  observedValue: string | null,
): CheckerResult {
  return {
    checkType,
    category: 'SECURITY',
    logicalStatus,
    severity: 'LOW',
    observedValue,
    expectedCondition: 'test',
    evidence: {},
    source: 'test',
    observedAt: new Date(),
    explanation: 'test',
    recommendationCode: null,
    errorReason: null,
    checkerVersion: '1.0.0',
    dnsRecords: [],
  };
}

describe('Phase 10 Monitoring', () => {
  describe('MonitoringChangeDetectorService', () => {
    const detector = new MonitoringChangeDetectorService();

    it('ignores insignificant MX order and whitespace/case differences', () => {
      const prev = {
        MX: {
          status: 'PASS',
          normalizedValue: '10 mx1.example.com, 20 mx2.example.com',
        },
        SPF: {
          status: 'PASS',
          normalizedValue: 'v=spf1 include:_spf.google.com -all',
        },
      };

      const changes = detector.detectChanges(
        [
          makeCheckerResult(
            'MX',
            'PASS',
            '20 MX2.EXAMPLE.COM, 10   mx1.example.com',
          ),
          makeCheckerResult(
            'SPF',
            'PASS',
            'V=SPF1   include:_spf.google.com   -all',
          ),
        ],
        prev,
      );

      expect(changes).toHaveLength(0);
    });

    it('does not treat DNS timeout (ERROR) or NOT_ASSESSED as a deleted record', () => {
      const prev = {
        SPF: { status: 'PASS', normalizedValue: 'v=spf1 -all' },
      };

      const changes = detector.detectChanges(
        [makeCheckerResult('SPF', 'ERROR', null)],
        prev,
      );
      expect(changes).toHaveLength(0);

      const snapshot = detector.buildSnapshot(
        [makeCheckerResult('SPF', 'ERROR', null)],
        prev,
      );
      expect(snapshot.SPF.status).toBe('PASS');
    });

    it('detects meaningful DEGRADED and RECOVERED changes', () => {
      const prev = {
        DMARC: { status: 'PASS', normalizedValue: 'v=dmarc1; p=reject' },
        SPF: { status: 'FAIL', normalizedValue: null },
      };

      const changes = detector.detectChanges(
        [
          makeCheckerResult('DMARC', 'WARNING', 'v=DMARC1; p=none'),
          makeCheckerResult('SPF', 'PASS', 'v=spf1 -all'),
        ],
        prev,
      );

      expect(changes).toHaveLength(2);
      expect(changes.find((c) => c.checkType === 'DMARC')?.kind).toBe(
        'DEGRADED',
      );
      expect(changes.find((c) => c.checkType === 'SPF')?.kind).toBe(
        'RECOVERED',
      );
    });

    it('detects a new blocklist listing and ignores an unchanged listing', () => {
      const previous = {
        BLOCKLISTS: {
          status: 'PASS',
          normalizedValue: '0 of 10 checks listed',
        },
      };

      const changed = detector.detectChanges(
        [makeCheckerResult('BLOCKLISTS', 'FAIL', '1 of 10 checks listed')],
        previous,
      );
      expect(changed).toHaveLength(1);
      expect(changed[0].kind).toBe('DEGRADED');

      const unchanged = detector.detectChanges(
        [makeCheckerResult('BLOCKLISTS', 'FAIL', '1 of 10 checks listed')],
        {
          BLOCKLISTS: {
            status: 'FAIL',
            normalizedValue: '1 of 10 checks listed',
          },
        },
      );
      expect(unchanged).toHaveLength(0);
    });
  });

  describe('MonitoringService', () => {
    it('returns stored overall, delivery and security scores for score history', async () => {
      const now = new Date('2026-12-09T12:00:00.000Z');
      const prisma = {
        monitoring_domains: {
          findFirst: jest.fn().mockResolvedValue({ id: 'mon-1' }),
        },
        monitoring_history: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'history-1',
              scan_id: 'scan-1',
              score: 82,
              grade: 'B',
              state: 'HEALTHY',
              changes: [],
              created_at: now,
              scans: {
                score_delivery: 88,
                score_security: 76,
                completed_at: now,
              },
            },
          ]),
          count: jest.fn().mockResolvedValue(1),
        },
      } as unknown as PrismaService;
      const service = new MonitoringService(
        prisma,
        {} as DomainVerificationService,
        new MonitoringChangeDetectorService(),
        {} as ScanOrchestratorService,
        {} as NotificationsService,
        {} as Queue<RunMonitoringDomainPayload>,
      );

      const result = await service.getMonitoringHistory('user-1', 'dom-1', {
        page: 1,
        limit: 20,
      });

      expect(result.items[0]).toEqual(
        expect.objectContaining({
          score: 82,
          deliveryScore: 88,
          securityScore: 76,
        }),
      );
    });

    it('updates an active schedule to daily or weekly intervals without re-enqueuing a baseline', async () => {
      const updateMonitoring = jest.fn().mockResolvedValue({
        id: 'mon-1',
        domain_id: 'dom-1',
        name: 'mystore.com',
        user_id: 'user-1',
        active: true,
        status: 'ACTIVE',
        interval_hours: 168,
        baseline_scan_id: 'scan-1',
      });
      const addQueue = jest.fn();
      const prisma = {
        domains: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'dom-1',
            name: 'mystore.com',
            user_id: 'user-1',
            deleted_at: null,
          }),
        },
        monitoring_domains: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'mon-1',
            domain_id: 'dom-1',
            name: 'mystore.com',
            user_id: 'user-1',
            active: true,
            status: 'ACTIVE',
            baseline_scan_id: 'scan-1',
          }),
          update: updateMonitoring,
        },
        audit_logs: { create: jest.fn().mockResolvedValue({}) },
      } as unknown as PrismaService;
      const domainVerification = {
        assertDomainVerified: jest.fn().mockResolvedValue(undefined),
      } as unknown as DomainVerificationService;

      const service = new MonitoringService(
        prisma,
        domainVerification,
        new MonitoringChangeDetectorService(),
        {} as ScanOrchestratorService,
        {} as NotificationsService,
        { add: addQueue } as unknown as Queue<RunMonitoringDomainPayload>,
      );

      await service.enableMonitoring('dom-1', 'user-1', 168);

      expect(updateMonitoring).toHaveBeenCalledWith(
        expect.objectContaining({
          data: asMatcher(expect.objectContaining({ interval_hours: 168 })),
        }),
      );
      expect(addQueue).not.toHaveBeenCalled();
    });

    it('updates a paused schedule without resuming monitoring', async () => {
      const pausedRecord = {
        id: 'mon-1',
        domain_id: 'dom-1',
        name: 'mystore.com',
        user_id: 'user-1',
        active: false,
        status: 'PAUSED',
        interval_hours: 24,
        baseline_scan_id: 'scan-1',
        current_score: null,
        current_grade: null,
        last_state: 'UNKNOWN',
        last_scanned_at: null,
        next_scan_at: null,
      };
      const updateMonitoring = jest.fn().mockResolvedValue({
        ...pausedRecord,
        interval_hours: 72,
      });
      const createAuditLog = jest.fn().mockResolvedValue({});
      const prisma = {
        domains: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'dom-1',
            name: 'mystore.com',
            user_id: 'user-1',
            deleted_at: null,
          }),
        },
        monitoring_domains: {
          findFirst: jest.fn().mockResolvedValue(pausedRecord),
          update: updateMonitoring,
        },
        audit_logs: { create: createAuditLog },
      } as unknown as PrismaService;
      const domainVerification = {
        assertDomainVerified: jest.fn().mockResolvedValue(undefined),
      } as unknown as DomainVerificationService;
      const service = new MonitoringService(
        prisma,
        domainVerification,
        new MonitoringChangeDetectorService(),
        {} as ScanOrchestratorService,
        {} as NotificationsService,
        {} as Queue<RunMonitoringDomainPayload>,
      );

      const result = await service.updateMonitoringSchedule(
        'dom-1',
        'user-1',
        72,
      );

      expect(updateMonitoring).toHaveBeenCalledWith({
        where: { id: 'mon-1' },
        data: { interval_hours: 72 },
      });
      expect(result).toEqual(
        expect.objectContaining({ active: false, intervalHours: 72 }),
      );
      expect(createAuditLog).toHaveBeenCalledTimes(1);
    });

    type UpdateCall = {
      where: { id: string };
      data: {
        status?: string;
        interval_hours?: number;
        next_scan_at?: Date;
      };
    };

    function buildScheduleService(record: Record<string, unknown>) {
      const update = jest
        .fn<Promise<Record<string, unknown>>, [UpdateCall]>()
        .mockImplementation(({ data }) =>
          Promise.resolve({ ...record, ...data }),
        );
      const prisma = {
        domains: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'dom-1',
            name: 'mystore.com',
            user_id: 'user-1',
            deleted_at: null,
          }),
        },
        monitoring_domains: {
          findFirst: jest.fn().mockResolvedValue(record),
          update,
          delete: jest.fn(),
        },
        audit_logs: { create: jest.fn().mockResolvedValue({}) },
      } as unknown as PrismaService;
      const service = new MonitoringService(
        prisma,
        {
          assertDomainVerified: jest.fn().mockResolvedValue(undefined),
        } as unknown as DomainVerificationService,
        new MonitoringChangeDetectorService(),
        {} as ScanOrchestratorService,
        {} as NotificationsService,
        { add: jest.fn() } as unknown as Queue<RunMonitoringDomainPayload>,
      );
      return { service, update, prisma };
    }

    const baseRecord = {
      id: 'mon-1',
      domain_id: 'dom-1',
      name: 'mystore.com',
      user_id: 'user-1',
      active: true,
      status: 'ACTIVE',
      interval_hours: 24,
      baseline_scan_id: 'scan-1',
      current_score: 80,
      current_grade: 'B',
      last_state: 'HEALTHY',
    };

    it('rebases the next run on the last scan when the interval changes', async () => {
      const last = new Date(Date.now() - 2 * 3600 * 1000);
      const { service, update } = buildScheduleService({
        ...baseRecord,
        last_scanned_at: last,
        next_scan_at: new Date(last.getTime() + 24 * 3600 * 1000),
      });

      await service.updateMonitoringSchedule('dom-1', 'user-1', 72);

      const { data } = update.mock.calls[0][0];
      expect(data.interval_hours).toBe(72);
      expect(data.next_scan_at?.getTime()).toBe(
        last.getTime() + 72 * 3600 * 1000,
      );
    });

    it('soft-disables monitoring and keeps data instead of deleting', async () => {
      const { service, update, prisma } = buildScheduleService({
        ...baseRecord,
        last_scanned_at: new Date(),
        next_scan_at: new Date(Date.now() + 3600 * 1000),
      });

      await service.disableMonitoring('dom-1', 'user-1');

      expect(update).toHaveBeenCalledWith({
        where: { id: 'mon-1' },
        data: { active: false, status: 'INACTIVE' },
      });
      const deleteFn = (
        prisma.monitoring_domains as unknown as { delete: jest.Mock }
      ).delete;
      expect(deleteFn).not.toHaveBeenCalled();
    });

    it('re-enables a disabled monitor with its baseline, interval and future schedule intact', async () => {
      const future = new Date(Date.now() + 5 * 3600 * 1000);
      const { service, update } = buildScheduleService({
        ...baseRecord,
        active: false,
        status: 'INACTIVE',
        interval_hours: 72,
        last_scanned_at: new Date(),
        next_scan_at: future,
      });

      await service.enableMonitoring('dom-1', 'user-1');

      const { data } = update.mock.calls[0][0];
      expect(data.status).toBe('ACTIVE');
      expect(data.interval_hours).toBe(72);
      expect(data.next_scan_at).toEqual(future);
    });

    it('throttles run-now when a check was started in the last few minutes', async () => {
      const { service, prisma } = buildScheduleService({
        ...baseRecord,
        last_scanned_at: new Date(),
        next_scan_at: new Date(Date.now() + 3600 * 1000),
      });
      (
        prisma.monitoring_domains as unknown as { updateMany: jest.Mock }
      ).updateMany = jest.fn().mockResolvedValue({ count: 0 });

      await expect(
        service.runMonitoringNow('dom-1', 'user-1'),
      ).rejects.toMatchObject({ status: 429 });
    });

    it('queues a run-now check without touching the schedule', async () => {
      const { service, update, prisma } = buildScheduleService({
        ...baseRecord,
        last_scanned_at: new Date(),
        next_scan_at: new Date(Date.now() + 3600 * 1000),
      });
      (
        prisma.monitoring_domains as unknown as { updateMany: jest.Mock }
      ).updateMany = jest.fn().mockResolvedValue({ count: 1 });

      const result = await service.runMonitoringNow('dom-1', 'user-1');

      expect(result.queued).toBe(true);
      expect(update).not.toHaveBeenCalled();
    });

    it('creates exactly one alert for an SPF/MX/DMARC/DKIM value change that still passes, and none for non-record checks', async () => {
      const create = jest.fn().mockResolvedValue({ id: 'alert-1' });
      const service = new MonitoringService(
        {
          alerts: { findUnique: jest.fn().mockResolvedValue(null), create },
        } as unknown as PrismaService,
        {} as DomainVerificationService,
        new MonitoringChangeDetectorService(),
        {} as ScanOrchestratorService,
        {} as NotificationsService,
        {} as Queue<RunMonitoringDomainPayload>,
      );
      const base = {
        previousStatus: 'PASS',
        newStatus: 'PASS',
        kind: 'MODIFIED',
        classification: 'CONFIRMED_CHANGE',
      };
      const ids = await (
        service as unknown as {
          createDeduplicatedAlerts: (...a: unknown[]) => Promise<string[]>;
        }
      ).createDeduplicatedAlerts(
        'mon-1',
        'dom-1',
        'user-1',
        'a.com',
        'scan-1',
        [
          {
            ...base,
            checkType: 'SPF',
            previousValue: 'v=spf1 a ~all',
            newValue: 'v=spf1 -all',
          },
          {
            ...base,
            checkType: 'TLS_CERTIFICATE',
            previousValue: '2027-01-01',
            newValue: '2027-04-01',
          },
        ],
      );
      expect(ids).toEqual(['alert-1']);
      expect(create).toHaveBeenCalledTimes(1);
      expect((create.mock.calls[0] as [{ data: unknown }])[0].data).toEqual(
        expect.objectContaining({
          type: 'DNS_RECORD_CHANGED',
          user_id: 'user-1',
          domain_id: 'dom-1',
          title: 'a.com: SPF record changed',
        }),
      );
    });

    it('keys the due-scan job on the scheduled occurrence so a resume in the same hour is not swallowed', async () => {
      const due = new Date('2026-12-11T10:05:00.000Z');
      const findMany = jest.fn().mockResolvedValue([
        {
          id: 'mon-1',
          domain_id: 'd1',
          user_id: 'u1',
          name: 'a.com',
          next_scan_at: due,
        },
      ]);
      const add = jest.fn().mockResolvedValue({});
      const service = new MonitoringService(
        { monitoring_domains: { findMany } } as unknown as PrismaService,
        {} as DomainVerificationService,
        new MonitoringChangeDetectorService(),
        {} as ScanOrchestratorService,
        {} as NotificationsService,
        { add } as unknown as Queue<RunMonitoringDomainPayload>,
      );
      await expect(service.enqueueDueMonitoringScans(25)).resolves.toBe(1);
      expect(add).toHaveBeenCalledWith(expect.any(String), expect.any(Object), {
        jobId: `monitor-mon-1-${due.getTime()}`,
      });
    });

    it('selects only active, verified, non-paused domains for due scan ticks', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const prisma = {
        monitoring_domains: { findMany },
      } as unknown as PrismaService;
      const service = new MonitoringService(
        prisma,
        {} as DomainVerificationService,
        new MonitoringChangeDetectorService(),
        {} as ScanOrchestratorService,
        {} as NotificationsService,
        {} as Queue<RunMonitoringDomainPayload>,
      );

      await expect(service.enqueueDueMonitoringScans(25)).resolves.toBe(0);
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: asMatcher(
            expect.objectContaining({
              active: true,
              status: { in: ['ACTIVE', 'PENDING_INITIAL_SCAN', 'FAILED'] },
            }),
          ),
        }),
      );
    });

    it('blocks enabling monitoring for unverified domains and skips disabled monitoring runs', async () => {
      const domainVerification = {
        assertDomainVerified: jest
          .fn()
          .mockRejectedValue(new ForbiddenException('Unverified domain')),
      } as unknown as DomainVerificationService;

      const prisma = {
        monitoring_domains: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'mon-1',
            active: false,
          }),
        },
      } as unknown as PrismaService;

      const service = new MonitoringService(
        prisma,
        domainVerification,
        new MonitoringChangeDetectorService(),
        {} as ScanOrchestratorService,
        {} as NotificationsService,
        {} as Queue<RunMonitoringDomainPayload>,
      );

      await expect(service.enableMonitoring('dom-1', 'user-1')).rejects.toThrow(
        ForbiddenException,
      );

      await expect(service.executeMonitoringRun('mon-1')).resolves.toEqual({
        outcome: 'skipped_inactive_or_unverified',
      });
    });
  });
});

describe('extractNameservers (regression: NS data lives in scan_results.summary)', () => {
  it('normalises, de-duplicates and sorts persisted nameservers', () => {
    expect(
      extractNameservers({
        domainBasics: {
          nameservers: [
            'NS2.Example.net.',
            'ns1.example.net',
            'ns1.example.net.',
            42,
          ],
        },
      }),
    ).toEqual(['ns1.example.net', 'ns2.example.net']);
  });

  it('returns an empty list when the summary has no nameserver data', () => {
    expect(extractNameservers(null)).toEqual([]);
    expect(extractNameservers({})).toEqual([]);
    expect(extractNameservers({ domainBasics: { nameservers: 'x' } })).toEqual(
      [],
    );
  });
});
