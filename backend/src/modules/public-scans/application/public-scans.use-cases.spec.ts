import { ConfigService } from '@nestjs/config';
import { DomainValidatorService } from '../../../common/domain/domain-validator.service';
import { CaptchaVerifier } from '../../../infrastructure/rate-limit/captcha-verifier.interface';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import {
  hashCapabilityToken,
  PublicScanRecord,
} from '../domain/public-scan.entity';
import {
  CaptchaChallengeRequiredError,
  PublicScanQueueError,
  PublicScanRateLimitError,
  ScanAccessDeniedError,
  ScanReportNotReadyError,
} from '../domain/public-scan.errors';
import { PublicScanQueuePort } from '../domain/public-scan-queue.port';
import { PublicScanRepositoryPort } from '../domain/public-scan.repository.port';
import { CreatePublicScanUseCase } from './create-public-scan.use-case';
import { GetPublicScanReportUseCase } from './get-public-scan-report.use-case';
import { GetPublicScanStatusUseCase } from './get-public-scan-status.use-case';

describe('Public Scans Use Cases', () => {
  const baseConfig: Record<string, unknown> = {
    IP_HASH_SECRET: 'test-secret',
    PUBLIC_SCAN_RATE_LIMIT_PER_IP_PER_HOUR: 40,
    PUBLIC_SCAN_RATE_LIMIT_PER_DOMAIN_PER_HOUR: 10,
    PUBLIC_SCAN_MAX_CONCURRENT_SCANS: 5,
    PUBLIC_SCAN_TTL_HOURS: 72,
  };

  const configService = {
    get: jest.fn((key: string, fallback?: unknown) =>
      key in baseConfig ? baseConfig[key] : fallback,
    ),
  } as unknown as ConfigService;

  const captchaVerifier: CaptchaVerifier = {
    verify: jest.fn().mockResolvedValue({ passed: true }),
  };

  function makeRepo(overrides: Partial<PublicScanRepositoryPort> = {}) {
    const createAnonymousScan = jest.fn<
      Promise<PublicScanRecord>,
      [
        {
          normalizedDomain: string;
          requesterIpHash: string;
          accessTokenHash: string;
          correlationId: string;
          expiresAt: Date;
        },
      ]
    >((input) =>
      Promise.resolve({
        id: 'scan-uuid-1',
        userId: null,
        normalizedDomain: input.normalizedDomain,
        status: 'QUEUED',
        scoreTotal: null,
        scoreDelivery: null,
        scoreSecurity: null,
        grade: null,
        rulesVersion: null,
        failureReason: null,
        accessTokenHash: input.accessTokenHash,
        accessRevokedAt: null,
        correlationId: input.correlationId,
        startedAt: null,
        completedAt: null,
        createdAt: new Date(),
        expiresAt: input.expiresAt,
      }),
    );
    const markFailed = jest.fn().mockResolvedValue(undefined);
    const repo: PublicScanRepositoryPort = {
      createAnonymousScan,
      findById: jest.fn().mockResolvedValue(null),
      findWithReportById: jest.fn().mockResolvedValue(null),
      countActiveAnonymousScansByIpHash: jest.fn().mockResolvedValue(0),
      markFailed,
      markRunning: jest.fn().mockResolvedValue(new Date()),
      markPartialOrchestrationComplete: jest.fn().mockResolvedValue(true),
      recoverStaleScans: jest.fn().mockResolvedValue(0),
      findQueuedScansOlderThan: jest.fn().mockResolvedValue([]),
      deleteExpiredAnonymousScans: jest.fn().mockResolvedValue(0),
      ...overrides,
    };
    return { repo, createAnonymousScan, markFailed };
  }

  function makeRateLimit(allowed = true) {
    return {
      consume: jest.fn().mockResolvedValue({
        allowed,
        current: allowed ? 1 : 21,
        limit: 20,
        retryAfterSeconds: 60,
      }),
    } as unknown as RateLimitService;
  }

  it('creates an anonymous scan, hashes the capability token, and enqueues without the raw token', async () => {
    const { repo, createAnonymousScan } = makeRepo();
    const enqueueScan = jest
      .fn<Promise<void>, [unknown]>()
      .mockResolvedValue(undefined);
    const queue: PublicScanQueuePort = { enqueueScan };
    const useCase = new CreatePublicScanUseCase(
      new DomainValidatorService(),
      makeRateLimit(true),
      configService,
      captchaVerifier,
      repo,
      queue,
    );

    const result = await useCase.execute({
      domain: '  Example.COM. ',
      clientIp: '203.0.113.10',
    });

    expect(result.scanId).toBe('scan-uuid-1');
    expect(result.domain).toBe('example.com');
    expect(result.status).toBe('QUEUED');
    expect(result.accessToken).toMatch(/^[0-9a-f]{64}$/);

    const repoCall = createAnonymousScan.mock.calls[0][0];
    expect(repoCall.accessTokenHash).toBe(
      hashCapabilityToken(result.accessToken),
    );
    expect(repoCall.accessTokenHash).not.toBe(result.accessToken);

    const queueCall = enqueueScan.mock.calls[0][0];
    expect(JSON.stringify(queueCall)).not.toContain(result.accessToken);
  });

  it('preserves full subdomain FQDN without truncating to the registrable domain', async () => {
    const { repo, createAnonymousScan } = makeRepo();
    const enqueueScan = jest
      .fn<Promise<void>, [unknown]>()
      .mockResolvedValue(undefined);
    const queue: PublicScanQueuePort = { enqueueScan };
    const useCase = new CreatePublicScanUseCase(
      new DomainValidatorService(),
      makeRateLimit(true),
      configService,
      captchaVerifier,
      repo,
      queue,
    );

    const result = await useCase.execute({
      domain: 'www.shop.next.co.uk',
      clientIp: '203.0.113.10',
    });

    expect(createAnonymousScan.mock.calls[0][0].normalizedDomain).toBe(
      'www.shop.next.co.uk',
    );
    expect(result.domain).toBe('www.shop.next.co.uk');
    expect(result.enteredDomain).toBe('www.shop.next.co.uk');
  });

  it('preserves multi-level and private-suffix subdomains such as domainpulse.aclclouds.online and shop.myshopify.com', async () => {
    const { repo, createAnonymousScan } = makeRepo();
    const enqueueScan = jest
      .fn<Promise<void>, [unknown]>()
      .mockResolvedValue(undefined);
    const useCase = new CreatePublicScanUseCase(
      new DomainValidatorService(),
      makeRateLimit(true),
      configService,
      captchaVerifier,
      repo,
      { enqueueScan },
    );

    for (const target of [
      'shop.myshopify.com',
      'domainpulse.aclclouds.online',
      'api.staging.example.com',
    ]) {
      const result = await useCase.execute({
        domain: target,
        clientIp: '203.0.113.10',
      });
      expect(result.domain).toBe(target);
      expect(result.enteredDomain).toBe(target);
    }

    expect(createAnonymousScan).toHaveBeenCalledTimes(3);
    expect(enqueueScan).toHaveBeenCalledTimes(3);
  });

  it('marks scan FAILED when queue submission fails', async () => {
    const { repo, markFailed } = makeRepo();
    const queue: PublicScanQueuePort = {
      enqueueScan: jest.fn().mockRejectedValue(new Error('Redis down')),
    };
    const useCase = new CreatePublicScanUseCase(
      new DomainValidatorService(),
      makeRateLimit(true),
      configService,
      captchaVerifier,
      repo,
      queue,
    );

    await expect(
      useCase.execute({ domain: 'example.com', clientIp: '203.0.113.10' }),
    ).rejects.toThrow(PublicScanQueueError);

    expect(markFailed).toHaveBeenCalledWith(
      'scan-uuid-1',
      'Unable to queue scan for background processing',
    );
  });

  it('enforces per-IP and per-domain rate limits and concurrent scan limits', async () => {
    const { repo } = makeRepo();
    const queue: PublicScanQueuePort = {
      enqueueScan: jest.fn().mockResolvedValue(undefined),
    };

    const rateLimitedUseCase = new CreatePublicScanUseCase(
      new DomainValidatorService(),
      makeRateLimit(false),
      configService,
      captchaVerifier,
      repo,
      queue,
    );

    await expect(
      rateLimitedUseCase.execute({
        domain: 'example.com',
        clientIp: '203.0.113.10',
      }),
    ).rejects.toThrow(PublicScanRateLimitError);

    const { repo: concurrentLimitedRepo } = makeRepo({
      countActiveAnonymousScansByIpHash: jest.fn().mockResolvedValue(5),
    });
    const concurrentUseCase = new CreatePublicScanUseCase(
      new DomainValidatorService(),
      makeRateLimit(true),
      configService,
      captchaVerifier,
      concurrentLimitedRepo,
      queue,
    );

    await expect(
      concurrentUseCase.execute({
        domain: 'example.com',
        clientIp: '203.0.113.10',
      }),
    ).rejects.toThrow(PublicScanRateLimitError);
  });

  it('rejects scan status/report access with missing, invalid, expired, or revoked capability', async () => {
    const validToken = 'a'.repeat(64);
    const baseScan: PublicScanRecord = {
      id: 'scan-1',
      userId: null,
      normalizedDomain: 'example.com',
      status: 'PARTIAL',
      scoreTotal: null,
      scoreDelivery: null,
      scoreSecurity: null,
      grade: null,
      rulesVersion: 'phase4-orchestration',
      failureReason: null,
      accessTokenHash: hashCapabilityToken(validToken),
      accessRevokedAt: null,
      correlationId: 'corr-1',
      startedAt: new Date(),
      completedAt: new Date(),
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    };

    const { repo: statusRepo } = makeRepo({
      findById: jest.fn().mockResolvedValue(baseScan),
    });
    const statusUseCase = new GetPublicScanStatusUseCase(statusRepo);
    const { repo: reportRepo } = makeRepo({
      findWithReportById: jest.fn().mockResolvedValue({
        scan: baseScan,
        checks: [],
        summary: null,
      }),
    });
    const reportUseCase = new GetPublicScanReportUseCase(reportRepo);

    // Scan ID alone (no capability)
    await expect(statusUseCase.execute('scan-1', undefined)).rejects.toThrow(
      ScanAccessDeniedError,
    );
    await expect(reportUseCase.execute('scan-1', undefined)).rejects.toThrow(
      ScanAccessDeniedError,
    );

    // Invalid capability
    await expect(statusUseCase.execute('scan-1', 'wrong')).rejects.toThrow(
      ScanAccessDeniedError,
    );

    // Expired capability
    const { repo: expiredRepo } = makeRepo({
      findById: jest.fn().mockResolvedValue({
        ...baseScan,
        expiresAt: new Date(Date.now() - 1000),
      }),
    });
    const expiredUseCase = new GetPublicScanStatusUseCase(expiredRepo);
    await expect(expiredUseCase.execute('scan-1', validToken)).rejects.toThrow(
      ScanAccessDeniedError,
    );

    // Revoked capability
    const { repo: revokedRepo } = makeRepo({
      findById: jest.fn().mockResolvedValue({
        ...baseScan,
        accessRevokedAt: new Date(),
      }),
    });
    const revokedUseCase = new GetPublicScanStatusUseCase(revokedRepo);
    await expect(revokedUseCase.execute('scan-1', validToken)).rejects.toThrow(
      ScanAccessDeniedError,
    );

    // Valid capability succeeds and leaks no private fields
    const status = await statusUseCase.execute('scan-1', validToken);
    expect(status.scanId).toBe('scan-1');
    expect(status.domain).toBe('example.com');
    expect(status.progressPercent).toBe(100);
    expect(status.completedChecks).toEqual([]);
    expect(JSON.stringify(status)).not.toContain('accessTokenHash');

    // RUNNING scan reads completedChecks from Redis and computes real progressPercent
    const { repo: runningRepo } = makeRepo({
      findById: jest.fn().mockResolvedValue({
        ...baseScan,
        status: 'RUNNING',
      }),
    });
    const runningUseCase = new GetPublicScanStatusUseCase(runningRepo, {
      getScanCompletedChecks: jest
        .fn()
        .mockResolvedValue(['MX', 'SPF', 'DMARC']),
    } as never);
    const runningStatus = await runningUseCase.execute('scan-1', validToken);
    expect(runningStatus.progressPercent).toBe(23);
    expect(runningStatus.completedChecks).toEqual(['MX', 'SPF', 'DMARC']);
    expect(runningStatus.totalChecksCount).toBe(13);

    // COMPLETE scan reports only the checks actually persisted for the report
    const { repo: completeRepo } = makeRepo({
      findById: jest
        .fn()
        .mockResolvedValue({ ...baseScan, status: 'COMPLETE' }),
      findWithReportById: jest.fn().mockResolvedValue({
        scan: baseScan,
        checks: [{ checkType: 'MX' }, { checkType: 'SPF' }],
        findings: [],
        summary: null,
      }),
    });
    const completeStatus = await new GetPublicScanStatusUseCase(
      completeRepo,
    ).execute('scan-1', validToken);
    expect(completeStatus.completedChecks).toEqual(['MX', 'SPF']);
  });

  it('throws ScanReportNotReadyError when scan is still QUEUED or RUNNING', async () => {
    const validToken = 'b'.repeat(64);
    const queuedScan: PublicScanRecord = {
      id: 'scan-2',
      userId: null,
      normalizedDomain: 'example.com',
      status: 'QUEUED',
      scoreTotal: null,
      scoreDelivery: null,
      scoreSecurity: null,
      grade: null,
      rulesVersion: null,
      failureReason: null,
      accessTokenHash: hashCapabilityToken(validToken),
      accessRevokedAt: null,
      correlationId: 'corr-2',
      startedAt: null,
      completedAt: null,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    };

    const { repo: queuedRepo } = makeRepo({
      findWithReportById: jest.fn().mockResolvedValue({
        scan: queuedScan,
        checks: [],
        findings: [],
        summary: null,
      }),
    });
    const reportUseCase = new GetPublicScanReportUseCase(queuedRepo);

    await expect(reportUseCase.execute('scan-2', validToken)).rejects.toThrow(
      ScanReportNotReadyError,
    );
  });

  it('returns safe report with findings, recommendations, null-score explanation, and supports revocation', async () => {
    const validToken = 'c'.repeat(64);
    // Extra legacy field on purpose: it must never appear in the public output.
    const partialScan = {
      id: 'scan-3',
      organisationId: 'org-secret-1',
      userId: 'user-secret-1',
      normalizedDomain: 'seller.example.com',
      status: 'PARTIAL',
      scoreTotal: null,
      scoreDelivery: null,
      scoreSecurity: null,
      grade: null,
      rulesVersion: 'v1.0.0',
      failureReason: null,
      accessTokenHash: hashCapabilityToken(validToken),
      accessRevokedAt: null,
      correlationId: 'corr-secret-3',
      startedAt: new Date(),
      completedAt: new Date(),
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    } as unknown as PublicScanRecord;

    const { repo } = makeRepo({
      findWithReportById: jest.fn().mockResolvedValue({
        scan: partialScan,
        checks: [
          {
            checkType: 'SPF',
            category: 'SECURITY',
            status: 'FAIL',
            score: 0,
            maxScore: 25,
            summary: 'No SPF record found.',
            observedValue: null,
            expectedCondition: 'Valid v=spf1 record',
            recommendationCode: 'ADD_SPF_RECORD',
            errorReason: null,
            evidenceSummary: { spfRecords: [] },
          },
          {
            checkType: 'DNSSEC',
            category: 'SECURITY',
            status: 'SKIPPED',
            score: null,
            maxScore: 10,
            summary: 'DoH not configured',
            observedValue: null,
            expectedCondition: 'DNSSEC AD=true',
            recommendationCode: null,
            errorReason: 'DOH_DNSSEC_URL not configured',
            evidenceSummary: null,
          },
        ],
        findings: [
          {
            checkType: 'SPF',
            severity: 'HIGH',
            title: 'SPF: Issue detected',
            detail: 'No SPF record found.',
          },
        ],
        summary: { limitations: ['DNSSEC was not assessed'] },
      }),
    });

    const reportUseCase = new GetPublicScanReportUseCase(repo);
    const report = await reportUseCase.execute('scan-3', validToken);

    expect(report.domain).toBe('seller.example.com');
    expect(report.scores.total).toBeNull();
    expect(report.scores.scoreExplanation).toContain('insufficient core DNS');
    expect(report.findings).toHaveLength(1);
    expect(report.recommendations).toHaveLength(1);
    expect(report.recommendations[0].affectedCheck).toBe('SPF');

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain('org-secret-1');
    expect(serialized).not.toContain('user-secret-1');
    expect(serialized).not.toContain('corr-secret-3');
    expect(serialized).not.toContain(partialScan.accessTokenHash!);
  });

  describe('reuse window cannot bypass abuse controls (BE-08)', () => {
    const cachedResult = JSON.stringify({
      scanId: 'cached-scan',
      domain: 'example.com',
      status: 'QUEUED',
      accessToken: 'tok',
      expiresAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    });

    function build(
      config: Record<string, unknown>,
      rateLimit: RateLimitService,
      verifier: CaptchaVerifier = captchaVerifier,
    ) {
      const get = jest.fn().mockResolvedValue(cachedResult);
      const redis = {
        getClient: () => ({ get, set: jest.fn(), del: jest.fn() }),
      };
      const cfg = {
        get: jest.fn((key: string, fallback?: unknown) =>
          key in config ? config[key] : fallback,
        ),
      } as unknown as ConfigService;
      const { repo } = makeRepo();
      const useCase = new CreatePublicScanUseCase(
        new DomainValidatorService(),
        rateLimit,
        cfg,
        verifier,
        repo,
        { enqueueScan: jest.fn() },
        redis as never,
      );
      return { useCase, get };
    }

    it('still enforces the IP rate limit when a cached result exists', async () => {
      const { useCase, get } = build(
        { ...baseConfig, PUBLIC_SCAN_REUSE_WINDOW_MINUTES: 10 },
        makeRateLimit(false),
      );
      await expect(
        useCase.execute({ domain: 'example.com', clientIp: '203.0.113.10' }),
      ).rejects.toBeInstanceOf(PublicScanRateLimitError);
      expect(get).not.toHaveBeenCalled();
    });

    it('still requires CAPTCHA when a cached result exists', async () => {
      const failing: CaptchaVerifier = {
        verify: jest
          .fn()
          .mockResolvedValue({ passed: false, reason: 'bad token' }),
      };
      // allowed=false on the activation counter means CAPTCHA is required.
      const { useCase, get } = build(
        {
          ...baseConfig,
          CAPTCHA_ENABLED: true,
          PUBLIC_SCAN_REUSE_WINDOW_MINUTES: 10,
        },
        makeRateLimit(false),
        failing,
      );
      await expect(
        useCase.execute({ domain: 'example.com', clientIp: '203.0.113.10' }),
      ).rejects.toBeInstanceOf(CaptchaChallengeRequiredError);
      expect(get).not.toHaveBeenCalled();
    });

    it('authenticated scans skip CAPTCHA/IP gates but use the per-user quota', async () => {
      const verify = jest.fn();
      const consume = jest.fn().mockResolvedValue({
        allowed: true,
        remaining: 59,
        retryAfterSeconds: 0,
      });
      const { useCase } = build(
        { ...baseConfig, CAPTCHA_ENABLED: true },
        { consume } as unknown as RateLimitService,
        { verify },
      );
      await useCase.execute({
        domain: 'example.com',
        clientIp: '203.0.113.10',
        authenticatedUserId: 'user-1',
      });
      expect(verify).not.toHaveBeenCalled();
      const keys = (consume.mock.calls as unknown[][]).map((c) => String(c[0]));
      expect(keys.some((k) => k.includes(':user:user-1'))).toBe(true);
      expect(keys.some((k) => k.includes(':ip:'))).toBe(false);
    });

    it('authenticated scans are rejected once the per-user quota is exhausted', async () => {
      const consume = jest.fn().mockResolvedValue({
        allowed: false,
        remaining: 0,
        retryAfterSeconds: 30,
      });
      const { useCase } = build(baseConfig, {
        consume,
      } as unknown as RateLimitService);
      await expect(
        useCase.execute({
          domain: 'example.com',
          clientIp: '203.0.113.10',
          authenticatedUserId: 'user-1',
        }),
      ).rejects.toBeInstanceOf(PublicScanRateLimitError);
    });

    it('returns the cached scan once the gates pass', async () => {
      const { useCase, get } = build(
        { ...baseConfig, PUBLIC_SCAN_REUSE_WINDOW_MINUTES: 10 },
        makeRateLimit(true),
      );
      const result = await useCase.execute({
        domain: 'example.com',
        clientIp: '203.0.113.10',
      });
      expect(result.scanId).toBe('cached-scan');
      expect(get).toHaveBeenCalledTimes(1);
    });
  });
});
