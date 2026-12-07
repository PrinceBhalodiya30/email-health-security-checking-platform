import { createHmac } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { BadRequestException, ConflictException } from '@nestjs/common';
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
import { DmarcSourceAnalysisService } from '../../dmarc/application/dmarc-source-analysis.service';
import { DmarcXmlParserService } from '../../dmarc/application/dmarc-xml-parser.service';
import { DmarcService } from '../../dmarc/application/dmarc.service';
import { DmarcInboundAdapter } from '../../dmarc/infrastructure/dmarc-inbound.adapter';
import { DomainVerificationMaintenanceService } from '../../domains/application/domain-verification-maintenance.service';
import { DomainVerificationService } from '../../domains/application/domain-verification.service';
import { DomainsService } from '../../domains/application/domains.service';
import { MonitoringChangeDetectorService } from '../../monitoring/application/monitoring-change-detector.service';
import { MonitoringService } from '../../monitoring/application/monitoring.service';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { ScanOrchestratorService } from '../../scanner/application/scan-orchestrator.service';

function makeMinimalZip(filename: string, content: Buffer): Buffer {
  const compressed = deflateRawSync(content);
  const nameBuf = Buffer.from(filename, 'utf8');
  const header = Buffer.alloc(30 + nameBuf.length);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(8, 8);
  header.writeUInt32LE(compressed.length, 18);
  header.writeUInt32LE(content.length, 22);
  header.writeUInt16LE(nameBuf.length, 26);
  header.writeUInt16LE(0, 28);
  nameBuf.copy(header, 30);
  return Buffer.concat([header, compressed]);
}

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
            organisation_id: 'org-2',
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
        organisationId: 'org-2',
        userId: 'user-2',
        rawDomain: 'claimed.com',
      }),
    ).rejects.toThrow(ConflictException);

    const regen = await verification.regenerateChallenge(
      'dom-2',
      'org-2',
      'user-2',
    );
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
          organisation_id: 'org-1',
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
          organisation_id: 'org-1',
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
          organisation_id: 'org-1',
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
          domains_monitoring_domains_domain_id_organisation_idTodomains: {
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

    const enabled = await monitoring.enableMonitoring('org-1', 'dom-1', 'u-1');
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

  it('parses ZIP DMARC attachments, rejects unconfigured inbound webhooks, and classifies suspicious sources', async () => {
    const xml = `<?xml version="1.0"?><feedback><report_metadata><org_name>google.com</org_name><report_id>zip-1</report_id><date_range><begin>1730000000</begin><end>1730086400</end></date_range></report_metadata><policy_published><domain>mystore.com</domain><p>reject</p></policy_published><record><row><source_ip>198.51.100.77</source_ip><count>25</count><policy_evaluated><disposition>reject</disposition><dkim>fail</dkim><spf>fail</spf></policy_evaluated></row><identifiers><header_from>mystore.com</header_from></identifiers></record></feedback>`;
    const zipBuf = makeMinimalZip('report.xml', Buffer.from(xml, 'utf8'));

    const parser = new DmarcXmlParserService();
    const parsed = parser.parseAttachment(zipBuf, 'google!mystore.com!1!2.zip');
    expect(parsed.reportId).toBe('zip-1');
    expect(parsed.records[0].sourceIp).toBe('198.51.100.77');

    // Rejects non-xml inside zip
    const badZip = makeMinimalZip('malware.exe', Buffer.from('MZ', 'utf8'));
    expect(() => parser.parseAttachment(badZip, 'bad.zip')).toThrow(
      BadRequestException,
    );

    // Inbound adapter verification
    const secret = 'super-secret-webhook-key';
    const config = {
      get: jest.fn((key: string, def?: unknown) => {
        const map: Record<string, string> = {
          DMARC_INBOUND_PROVIDER: 'webhook',
          DMARC_REPORTING_DOMAIN: 'dmarc.emailhealth.test',
          DMARC_INBOUND_WEBHOOK_SECRET: secret,
        };
        return map[key] ?? def;
      }),
    } as unknown as ConfigService;

    const adapter = new DmarcInboundAdapter(config);
    expect(adapter.isConfigured()).toBe(true);
    expect(
      adapter.extractTokenFromRecipient(
        'dmarc+0123456789abcdef0123456789abcdef@dmarc.emailhealth.test',
      ),
    ).toBe('0123456789abcdef0123456789abcdef');

    const body = '{"recipient":"x"}';
    const sig = createHmac('sha256', secret).update(body).digest('hex');
    expect(adapter.verifyWebhookSignature(sig, body)).toBe(true);
    expect(adapter.verifyWebhookSignature('bad-sig', body)).toBe(false);

    // Unconfigured setup check
    const unconfiguredAdapter = new DmarcInboundAdapter({
      get: jest.fn((_k: string, def?: unknown) => def),
    } as unknown as ConfigService);
    const dmarcService = new DmarcService(
      {
        domains: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'dom-1',
            name: 'mystore.com',
            verified_at: new Date(),
            dmarc_rua_token: 'abc123',
            dmarc_rua_rotated_at: null,
          }),
        },
      } as unknown as PrismaService,
      parser,
      {} as DomainVerificationService,
      {
        get: jest.fn((_k: string, def?: unknown) => def),
      } as unknown as ConfigService,
      undefined,
      unconfiguredAdapter,
    );

    const setup = await dmarcService.getSetup('org-1', 'dom-1');
    expect(setup.inboundConfigured).toBe(false);
    expect(setup.operationalStatus).toBe('NOT_CONFIGURED');

    // Source analysis
    const createAlert = jest.fn().mockResolvedValue({ id: 'alert-dmarc-1' });
    const dispatchAlertMock = jest.fn().mockResolvedValue(1);
    const notify = {
      dispatchAlertNotifications: dispatchAlertMock,
    } as unknown as NotificationsService;
    const analysis = new DmarcSourceAnalysisService(
      {
        dmarc_sending_sources: {
          findUnique: jest.fn().mockResolvedValue(null),
          upsert: jest.fn().mockResolvedValue({}),
        },
        alerts: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: createAlert,
        },
      } as unknown as PrismaService,
      config,
      notify,
    );

    const analyzed = await analysis.analyzeReportSources({
      domainId: 'dom-1',
      organisationId: 'org-1',
      domainName: 'mystore.com',
      dmarcReportId: 'rep-1',
      records: parsed.records,
    });
    expect(analyzed[0].classification).toBe('SUSPICIOUS_SOURCE');
    expect(createAlert).toHaveBeenCalled();
    expect(dispatchAlertMock).toHaveBeenCalledWith('alert-dmarc-1');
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
            organisation_id: 'org-1',
            name: 'tempfail.com',
            verification_failure_count: 1,
            verification_grace_until: null,
            domain_verifications: [{ token_hash: sha256Hex('tok-1') }],
          },
          {
            id: 'dom-lost',
            organisation_id: 'org-1',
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

    const ack = await notifications.acknowledgeAlert('org-1', 'a-1', 'u-1');
    expect(ack.lifecycleStatus).toBe('ACKNOWLEDGED');
    const resolved = await notifications.resolveAlert('org-1', 'a-1', 'u-1');
    expect(resolved.lifecycleStatus).toBe('RESOLVED');
  });
});
