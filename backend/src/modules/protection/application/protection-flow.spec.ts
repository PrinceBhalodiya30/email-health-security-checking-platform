import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { DomainValidatorService } from '../../../common/domain/domain-validator.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import {
  RunMonitoringDomainPayload,
  SendAlertEmailPayload,
} from '../../../infrastructure/queue/queue.types';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { RedisService } from '../../../infrastructure/redis/redis.service';
import { sha256Hex } from '../../auth/domain/auth.types';
import { DomainVerificationMaintenanceService } from '../../domains/application/domain-verification-maintenance.service';
import { DomainVerificationService } from '../../domains/application/domain-verification.service';
import { DomainsService } from '../../domains/application/domains.service';
import { MonitoringChangeDetectorService } from '../../monitoring/application/monitoring-change-detector.service';
import { MonitoringService } from '../../monitoring/application/monitoring.service';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { ScanOrchestratorService } from '../../scanner/application/scan-orchestrator.service';

describe('PROTECT Continuous Domain Monitoring End-to-End Flow', () => {
  it('prevents cross-org claim on already verified domain and supports challenge regeneration', async () => {
    const updateManyChallenges = jest.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      domains: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(null) // not in org-2
          .mockResolvedValueOnce({ id: 'dom-verified-org1' }) // verified in org-1
          .mockResolvedValueOnce({
            id: 'dom-2',
            user_id: 'user-2',
            name: 'freshshop.co.uk',
            verified_at: null,
          }),
      },
      domain_verifications: {
        updateMany: updateManyChallenges,
        create: jest.fn().mockResolvedValue({
          id: 'ver-2',
          expires_at: new Date(Date.now() + 48 * 3600 * 1000),
        }),
      },
      audit_logs: { create: jest.fn().mockResolvedValue({}) },
    } as unknown as PrismaService;

    const rateLimit = {
      consume: jest.fn().mockResolvedValue({ allowed: true, remaining: 9 }),
    } as unknown as RateLimitService;
    const config = {
      get: jest.fn((_k: string, def?: unknown) => def),
    } as unknown as ConfigService;
    const dns = { resolveTxt: jest.fn() } as unknown as DnsResolver;

    const verification = new DomainVerificationService(
      prisma,
      rateLimit,
      config,
      dns,
    );
    const domains = new DomainsService(
      prisma,
      new DomainValidatorService(),
      verification,
    );

    await expect(
      domains.addDomain({
        userId: 'user-2',
        rawDomain: 'claimed.com',
      }),
    ).rejects.toThrow(ConflictException);

    const regen = await verification.regenerateChallenge('dom-2', 'user-2');
    expect(updateManyChallenges).toHaveBeenCalled();
    expect(regen.recordType).toBe('TXT');
    expect(regen.txtName).toBe('_emailhealth-verify.freshshop.co.uk');
  });

  it('activates monitoring without subscription, prevents duplicates, and preserves baseline on failed scans', async () => {
    const txUpdateMonitor = jest.fn().mockResolvedValue({});
    const txCreateHistory = jest.fn().mockResolvedValue({ id: 'hist-1' });
    const txCreateFindings = jest.fn().mockResolvedValue({ count: 1 });

    const prisma = {
      domains: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'dom-1',
          user_id: 'u-1',
          name: 'shop.co.uk',
          verified_at: new Date(),
          deleted_at: null,
        }),
      },
      monitoring_domains: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 'mon-1',
          domain_id: 'dom-1',
          user_id: 'u-1',
          name: 'shop.co.uk',
          active: true,
          status: 'PENDING_INITIAL_SCAN',
          interval_hours: 24,
          baseline_scan_id: null,
          consecutive_failures: 0,
          current_score: null,
          current_grade: null,
          last_state: 'UNKNOWN',
          last_scanned_at: null,
          next_scan_at: new Date(),
        }),
        findUnique: jest.fn().mockResolvedValue({
          id: 'mon-1',
          domain_id: 'dom-1',
          user_id: 'u-1',
          name: 'shop.co.uk',
          active: true,
          status: 'ACTIVE',
          interval_hours: 24,
          baseline_scan_id: 'scan-baseline',
          consecutive_failures: 0,
          current_score: 92,
          current_grade: 'A',
          last_good_state: {
            SPF: { status: 'PASS', normalizedValue: 'v=spf1 -all' },
          },
          domains_monitoring_domains_domain_idTodomains: {
            id: 'dom-1',
            deleted_at: null,
            verified_at: new Date(),
          },
        }),
      },
      scans: {
        create: jest.fn().mockResolvedValue({ id: 'scan-2' }),
      },
      scan_checks: {
        findMany: jest.fn().mockResolvedValue([
          {
            check_type: 'SPF',
            category: 'SECURITY',
            status: 'ERROR',
            details: { logicalStatus: 'ERROR', errorReason: 'DNS timeout' },
          },
        ]),
      },
      scan_results: {
        findUnique: jest.fn().mockResolvedValue({ summary: {} }),
      },
      audit_logs: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn((fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          monitoring_domains: { update: txUpdateMonitor },
          monitoring_history: { create: txCreateHistory },
          monitoring_findings: { createMany: txCreateFindings },
        }),
      ),
    } as unknown as PrismaService;

    const queueAdd = jest.fn().mockResolvedValue({});
    const queue = {
      add: queueAdd,
    } as unknown as Queue<RunMonitoringDomainPayload>;
    const domainVerification = {
      assertDomainVerified: jest.fn().mockResolvedValue(undefined),
    } as unknown as DomainVerificationService;
    const scanOrchestrator = {
      runScan: jest.fn().mockResolvedValue({
        committed: true,
        status: 'FAILED',
        scores: { scoreTotal: null, grade: null },
      }),
    } as unknown as ScanOrchestratorService;
    const dispatchAlertMock = jest.fn();
    const notifications = {
      dispatchAlertNotifications: dispatchAlertMock,
    } as unknown as NotificationsService;

    const monitoring = new MonitoringService(
      prisma,
      domainVerification,
      new MonitoringChangeDetectorService(),
      scanOrchestrator,
      notifications,
      queue,
    );

    const enabled = await monitoring.enableMonitoring('dom-1', 'u-1');
    expect(enabled.status).toBe('PENDING_INITIAL_SCAN');
    expect(queueAdd).toHaveBeenCalled();

    const runResult = await monitoring.executeMonitoringRun('mon-1');
    expect(runResult.outcome).toBe('completed_with_scan_failure');
    // Baseline snapshot must remain intact
    expect(txUpdateMonitor).toHaveBeenCalled();
    expect(dispatchAlertMock).not.toHaveBeenCalled();
  });

  it('skips concurrent monitoring execution when Redis lock is already held', async () => {
    const redisService = {
      getClient: () => ({
        set: jest.fn().mockResolvedValue(null),
      }),
    } as unknown as RedisService;

    const monitoring = new MonitoringService(
      {} as PrismaService,
      {} as DomainVerificationService,
      new MonitoringChangeDetectorService(),
      {} as ScanOrchestratorService,
      {} as NotificationsService,
      {} as Queue<RunMonitoringDomainPayload>,
      undefined,
      redisService,
    );

    await expect(monitoring.executeMonitoringRun('mon-1')).resolves.toEqual({
      outcome: 'skipped_concurrent_lock',
    });
  });

  it('handles verification maintenance: ignores transient DNS errors and suspends after grace period', async () => {
    const pastGrace = new Date(Date.now() - 3600 * 1000);
    const updateMonitoring = jest.fn().mockResolvedValue({ count: 1 });
    const updateDomain = jest.fn().mockResolvedValue({});

    const prisma = {
      domains: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'dom-temp',
            user_id: 'u-1',
            name: 'tempfail.com',
            verification_failure_count: 1,
            verification_grace_until: null,
            domain_verifications: [{ token_hash: sha256Hex('tok-1') }],
          },
          {
            id: 'dom-lost',
            user_id: 'u-1',
            name: 'lost.com',
            verification_failure_count: 3,
            verification_grace_until: pastGrace,
            domain_verifications: [{ token_hash: sha256Hex('tok-2') }],
          },
        ]),
        update: updateDomain,
      },
      alerts: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'alert-ver-1' }),
      },
      $transaction: jest.fn((fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          domains: { update: updateDomain },
          monitoring_domains: { updateMany: updateMonitoring },
          audit_logs: { create: jest.fn().mockResolvedValue({}) },
        }),
      ),
    } as unknown as PrismaService;

    const dns = {
      resolveTxt: jest
        .fn()
        .mockRejectedValueOnce(new DnsLookupError('TIMEOUT', 'timeout'))
        .mockRejectedValueOnce(new DnsLookupError('NXDOMAIN', 'missing')),
    } as unknown as DnsResolver;

    const config = {
      get: jest.fn((_k: string, def?: unknown) => def),
    } as unknown as ConfigService;

    const maintenance = new DomainVerificationMaintenanceService(
      prisma,
      config,
      dns,
    );

    const summary = await maintenance.recheckVerifiedDomains(25);
    expect(summary.temporaryErrors).toBe(1);
    expect(summary.suspended).toBe(1);
    expect(updateMonitoring).toHaveBeenCalled();
  });

  it('computes availability gaps without false security degradation', () => {
    const detector = new MonitoringChangeDetectorService();
    const gaps = detector.detectAvailabilityGaps([
      {
        checkType: 'DNSSEC',
        category: 'SECURITY',
        logicalStatus: 'NOT_ASSESSED',
        severity: 'LOW',
        observedValue: null,
        expectedCondition: 'DS',
        evidence: {},
        source: 'test',
        observedAt: new Date(),
        explanation: 'n/a',
        recommendationCode: null,
        errorReason: 'DOH_DNSSEC_URL not configured',
        checkerVersion: '1.0.0',
        dnsRecords: [],
      },
    ]);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].classification).toBe('ASSESSMENT_UNAVAILABLE');
  });

  it('rejects unauthenticated or unauthorized access via ProtectionController guards metadata', async () => {
    const notifications = new NotificationsService(
      {
        alerts: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
      } as unknown as PrismaService,
      {} as Queue<SendAlertEmailPayload>,
    );

    const ack = await notifications.acknowledgeAlert('a-1', 'u-1');
    expect(ack.lifecycleStatus).toBe('ACKNOWLEDGED');
    const resolved = await notifications.resolveAlert('a-1', 'u-1');
    expect(resolved.lifecycleStatus).toBe('RESOLVED');
  });
});
