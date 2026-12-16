import { DomainChecker } from '../domain/checker.interface';
import { DkimChecker } from '../infrastructure/checkers/dkim.checker';
import { ScanRecheckService } from './scan-recheck.service';
import { ScoringService } from './scoring.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';

const allowAllRateLimit = {
  consume: jest.fn().mockResolvedValue({
    allowed: true,
    current: 1,
    limit: 100,
    retryAfterSeconds: 0,
  }),
} as unknown as RateLimitService;

function createPrismaMock() {
  const create = jest.fn((args: { data: Record<string, unknown> }) =>
    Promise.resolve(args),
  );
  const findMany = jest.fn(() => Promise.resolve([]));
  const prisma = {
    scan_recheck_results: {
      create,
      findMany,
    },
  } as unknown as PrismaService;
  return { prisma, create };
}

describe('ScanRecheckService', () => {
  it('rechecks DMARC and returns FIXED with positive score delta when now passing', async () => {
    const dmarcChecker: DomainChecker = {
      checkType: 'DMARC',
      execute: jest.fn().mockResolvedValue({
        checkType: 'DMARC',
        category: 'SECURITY',
        logicalStatus: 'PASS',
        severity: 'LOW',
        observedValue: 'v=DMARC1; p=quarantine; rua=mailto:dmarc@example.com',
        expectedCondition: 'Valid DMARC record',
        evidence: { policy: 'quarantine', tags: { p: 'quarantine' } },
        source: 'dns',
        observedAt: new Date(),
        explanation: 'DMARC policy is p=quarantine.',
        recommendationCode: null,
        errorReason: null,
        checkerVersion: '1.0.0',
        dnsRecords: [],
      }),
    };

    const service = new ScanRecheckService(
      [dmarcChecker],
      {} as DkimChecker,
      new ScoringService(),
      createPrismaMock().prisma,
      allowAllRateLimit,
    );

    const res = await service.recheckSingleCheck({
      scanId: 'scan-1',
      domain: 'example.com',
      checkType: 'DMARC',
      rulesVersion: 'v1.1.1',
      previousScoreTotal: 59,
      previousChecks: [
        {
          checkType: 'MX',
          category: 'DELIVERY',
          status: 'PASS',
          observedValue: 'mx.example.com',
          expectedCondition: null,
          recommendationCode: null,
          errorReason: null,
          evidenceSummary: null,
        },
        {
          checkType: 'SPF',
          category: 'SECURITY',
          status: 'PASS',
          observedValue: 'v=spf1 ~all',
          expectedCondition: null,
          recommendationCode: null,
          errorReason: null,
          evidenceSummary: null,
        },
        {
          checkType: 'DMARC',
          category: 'SECURITY',
          status: 'FAIL',
          observedValue: null,
          expectedCondition: null,
          recommendationCode: 'ADD_DMARC',
          errorReason: null,
          evidenceSummary: null,
        },
      ],
    });

    expect(res.outcome).toBe('FIXED');
    expect(res.currentStatus).toBe('PASS');
    expect(res.newScore).toBe(100);
    expect(res.scoreDelta).toBe(41);
  });

  it('returns ALREADY_OK (not FIXED) when the check passed in the original scan and still passes', async () => {
    const dmarcChecker: DomainChecker = {
      checkType: 'DMARC',
      execute: jest.fn().mockResolvedValue({
        checkType: 'DMARC',
        category: 'SECURITY',
        logicalStatus: 'PASS',
        severity: 'LOW',
        observedValue: 'v=DMARC1; p=reject; rua=mailto:dmarc@example.com',
        expectedCondition: 'Valid DMARC record',
        evidence: { policy: 'reject' },
        source: 'dns',
        observedAt: new Date(),
        explanation: 'DMARC policy is p=reject.',
        recommendationCode: null,
        errorReason: null,
        checkerVersion: '1.0.0',
        dnsRecords: [],
      }),
    };
    const { prisma, create } = createPrismaMock();
    const service = new ScanRecheckService(
      [dmarcChecker],
      {} as DkimChecker,
      new ScoringService(),
      prisma,
      allowAllRateLimit,
    );
    const res = await service.recheckSingleCheck({
      scanId: 'scan-1',
      domain: 'example.com',
      checkType: 'DMARC',
      rulesVersion: 'v1.1.1',
      previousScoreTotal: 90,
      previousChecks: [
        {
          checkType: 'DMARC',
          category: 'SECURITY',
          status: 'PASS',
          observedValue: 'v=DMARC1; p=reject',
          expectedCondition: null,
          recommendationCode: null,
          errorReason: null,
          evidenceSummary: null,
        },
      ],
    });
    expect(res.outcome).toBe('ALREADY_OK');
    expect(res.currentStatus).toBe('PASS');
    expect(create).toHaveBeenCalledTimes(1);
    const persisted = create.mock.calls[0][0];
    expect(persisted.data.outcome).toBe('ALREADY_OK');
  });

  it('returns NOT_YET when DMARC is still missing', async () => {
    const dmarcChecker: DomainChecker = {
      checkType: 'DMARC',
      execute: jest.fn().mockResolvedValue({
        checkType: 'DMARC',
        category: 'SECURITY',
        logicalStatus: 'FAIL',
        severity: 'HIGH',
        observedValue: null,
        expectedCondition: 'Valid DMARC record',
        evidence: {},
        source: 'dns',
        observedAt: new Date(),
        explanation: 'No DMARC record found.',
        recommendationCode: 'ADD_DMARC',
        errorReason: null,
        checkerVersion: '1.0.0',
        dnsRecords: [],
      }),
    };

    const service = new ScanRecheckService(
      [dmarcChecker],
      {} as DkimChecker,
      new ScoringService(),
      createPrismaMock().prisma,
      allowAllRateLimit,
    );

    const res = await service.recheckSingleCheck({
      scanId: 'scan-1',
      domain: 'example.com',
      checkType: 'DMARC',
      rulesVersion: 'v1.1.1',
      previousScoreTotal: 59,
      previousChecks: [
        {
          checkType: 'MX',
          category: 'DELIVERY',
          status: 'PASS',
          observedValue: 'mx.example.com',
          expectedCondition: null,
          recommendationCode: null,
          errorReason: null,
          evidenceSummary: null,
        },
        {
          checkType: 'SPF',
          category: 'SECURITY',
          status: 'PASS',
          observedValue: 'v=spf1 ~all',
          expectedCondition: null,
          recommendationCode: null,
          errorReason: null,
          evidenceSummary: null,
        },
        {
          checkType: 'DMARC',
          category: 'SECURITY',
          status: 'FAIL',
          observedValue: null,
          expectedCondition: null,
          recommendationCode: 'ADD_DMARC',
          errorReason: null,
          evidenceSummary: null,
        },
      ],
    });

    expect(res.outcome).toBe('NOT_YET');
    expect(res.newScore).toBe(59);
    expect(res.scoreDelta).toBe(0);
  });

  it('persists fresh evidence and does not claim a fix when a passing result has no evidence', async () => {
    const checker: DomainChecker = {
      checkType: 'DMARC',
      execute: jest.fn().mockResolvedValue({
        checkType: 'DMARC',
        category: 'SECURITY',
        logicalStatus: 'PASS',
        severity: 'LOW',
        observedValue: null,
        expectedCondition: 'Valid DMARC record',
        evidence: {},
        source: 'dns',
        observedAt: new Date(),
        explanation: 'No evidence was returned.',
        recommendationCode: null,
        errorReason: null,
        checkerVersion: '1.0.0',
        dnsRecords: [],
      }),
    };
    const { prisma, create } = createPrismaMock();
    const service = new ScanRecheckService(
      [checker],
      {} as DkimChecker,
      new ScoringService(),
      prisma,
      allowAllRateLimit,
    );

    const result = await service.recheckSingleCheck({
      scanId: 'scan-1',
      domain: 'example.com',
      checkType: 'DMARC',
      rulesVersion: 'v1.1.1',
      previousScoreTotal: 59,
      previousChecks: [
        {
          checkType: 'DMARC',
          category: 'SECURITY',
          status: 'FAIL',
          observedValue: null,
          expectedCondition: null,
          recommendationCode: 'ADD_DMARC',
          errorReason: null,
          evidenceSummary: null,
        },
      ],
    });

    expect(result.outcome).toBe('UNKNOWN');
    expect(result.newScore).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
    const savedResult = create.mock.calls[0]?.[0].data;
    expect(savedResult?.result_kind).toBe('SINGLE_CHECK');
    expect(savedResult?.outcome).toBe('UNKNOWN');
    expect(savedResult?.evidence).toEqual({});
    expect(savedResult?.dns_records).toEqual([]);
  });

  it('rejects rechecking a check absent from the source scan', async () => {
    const execute = jest.fn();
    const checker: DomainChecker = {
      checkType: 'DMARC',
      execute,
    };
    const service = new ScanRecheckService(
      [checker],
      {} as DkimChecker,
      new ScoringService(),
      createPrismaMock().prisma,
      allowAllRateLimit,
    );

    await expect(
      service.recheckSingleCheck({
        scanId: 'scan-1',
        domain: 'example.com',
        checkType: 'DMARC',
        rulesVersion: 'v1.1.1',
        previousScoreTotal: 59,
        previousChecks: [],
      }),
    ).rejects.toThrow('This check was not included in the original scan');
    expect(execute).not.toHaveBeenCalled();
  });

  it('persists custom DKIM selector results with the scan', async () => {
    const { prisma, create } = createPrismaMock();
    const dkimChecker = {
      checkCustomSelector: jest.fn().mockResolvedValue({
        selector: 'selector1',
        fqdn: 'selector1._domainkey.example.com',
        status: 'VALID',
        validKey: true,
        keyType: 'rsa',
        keyBits: 2048,
        record: 'v=DKIM1; p=...',
        cnameTarget: 'keys.provider.example',
        detail: 'Valid DKIM key.',
      }),
    } as unknown as DkimChecker;
    const service = new ScanRecheckService(
      [],
      dkimChecker,
      new ScoringService(),
      prisma,
      allowAllRateLimit,
    );

    const result = await service.checkCustomDkimSelector(
      'scan-1',
      'example.com',
      'selector1',
      'user-1',
    );

    expect(result.cnameTarget).toBe('keys.provider.example');
    expect(create).toHaveBeenCalledTimes(1);
    const savedResult = create.mock.calls[0]?.[0].data;
    expect(savedResult?.scan_id).toBe('scan-1');
    expect(savedResult?.user_id).toBe('user-1');
    expect(savedResult?.check_type).toBe('DKIM');
    expect(savedResult?.result_kind).toBe('CUSTOM_DKIM_SELECTOR');
    expect(savedResult?.selector).toBe('selector1');
    expect(savedResult?.outcome).toBe('VALID');
  });
});

describe('ScanRecheckService custom DKIM selector scoring', () => {
  const chk = (
    checkType: string,
    status: string,
    evidenceSummary: Record<string, unknown> = {},
  ) => ({
    checkType,
    category: 'SECURITY',
    status,
    observedValue: 'v=x',
    expectedCondition: 'ok',
    recommendationCode: null,
    errorReason: null,
    evidenceSummary,
  });
  const previousChecks = [
    chk('MX', 'PASS'),
    chk('SPF', 'PASS'),
    chk('DMARC', 'PASS', { policy: 'reject', pct: 100 }),
    chk('DKIM', 'NOT_ASSESSED'),
  ];
  const build = (status: string, validKey: boolean) => {
    const { prisma, create } = createPrismaMock();
    const dkimChecker = {
      checkCustomSelector: jest.fn().mockResolvedValue({
        selector: 'sel1',
        fqdn: 'sel1._domainkey.example.com',
        status,
        validKey,
        keyType: validKey ? 'rsa' : null,
        keyBits: validKey ? 2048 : null,
        record: validKey ? 'v=DKIM1; p=abc' : null,
        cnameTarget: null,
        detail: 'detail',
      }),
    } as unknown as DkimChecker;
    return {
      create,
      service: new ScanRecheckService(
        [],
        dkimChecker,
        new ScoringService(),
        prisma,
        allowAllRateLimit,
      ),
    };
  };

  it('lifts the DKIM-unverified cap and records the score effect for a VALID selector', async () => {
    const { service, create } = build('VALID', true);
    const result = await service.checkCustomDkimSelector(
      'scan-1',
      'example.com',
      'sel1',
      null,
      { rulesVersion: 'v1.3.0', previousScoreTotal: 89, previousChecks },
    );
    expect(result.newScore).toBeGreaterThan(89);
    expect(result.scoreDelta).toBe((result.newScore ?? 0) - 89);
    const saved = create.mock.calls[0]?.[0].data;
    expect(saved?.current_status).toBe('PASS');
    expect(saved?.new_score).toBe(result.newScore);
    expect(saved?.previous_score).toBe(89);
  });

  it('records no score change for a selector that is not valid', async () => {
    const { service, create } = build('NOT_FOUND', false);
    const result = await service.checkCustomDkimSelector(
      'scan-1',
      'example.com',
      'sel1',
      null,
      { rulesVersion: 'v1.3.0', previousScoreTotal: 89, previousChecks },
    );
    expect(result.newScore).toBeNull();
    expect(create.mock.calls[0]?.[0].data.current_status).toBe('NOT_FOUND');
  });
});

describe('ScanRecheckService rate limiting', () => {
  const build = (allowed: boolean) => {
    const consume = jest.fn().mockResolvedValue({
      allowed,
      current: 21,
      limit: 20,
      retryAfterSeconds: 42,
    });
    const checkCustomSelector = jest.fn();
    const checker = { checkType: 'DMARC', check: jest.fn() };
    const service = new ScanRecheckService(
      [checker as never],
      { checkCustomSelector } as unknown as DkimChecker,
      new ScoringService(),
      {} as never,
      { consume } as unknown as RateLimitService,
    );
    return { service, consume, checker, checkCustomSelector };
  };

  const input = {
    scanId: 'scan-1',
    domain: 'example.com',
    checkType: 'DMARC' as const,
    rulesVersion: 'v1.1.1',
    previousScoreTotal: null,
    previousChecks: [],
  };

  it('rejects with 429 before running any probe once the scan bucket is exhausted', async () => {
    const { service, checker } = build(false);

    await expect(service.recheckSingleCheck(input)).rejects.toMatchObject({
      status: 429,
    });
    expect(checker.check).not.toHaveBeenCalled();
  });

  it('applies the same limit to custom DKIM selector probes', async () => {
    const { service, checkCustomSelector } = build(false);

    await expect(
      service.checkCustomDkimSelector('scan-1', 'example.com', 'sel1'),
    ).rejects.toMatchObject({ status: 429 });
    expect(checkCustomSelector).not.toHaveBeenCalled();
  });

  it('also meters per user for signed-in callers, per scan only for token callers', async () => {
    const authed = build(false);
    await authed.service
      .recheckSingleCheck({ ...input, actorUserId: 'user-1' })
      .catch(() => undefined);
    expect(authed.consume).toHaveBeenCalledWith('recheck:scan:scan-1', 20, 600);

    const allowedAuthed = build(true);
    await allowedAuthed.service
      .recheckSingleCheck({ ...input, actorUserId: 'user-1' })
      .catch(() => undefined);
    const keys = (allowedAuthed.consume.mock.calls as [string][]).map(
      (c) => c[0],
    );
    expect(keys).toEqual(['recheck:scan:scan-1', 'recheck:user:user-1']);

    const anonymous = build(true);
    await anonymous.service.recheckSingleCheck(input).catch(() => undefined);
    expect(
      (anonymous.consume.mock.calls as [string][]).map((c) => c[0]),
    ).toEqual(['recheck:scan:scan-1']);
  });

  it('does not move the overall score when a rechecked finding is unchanged', async () => {
    const spfChecker: DomainChecker = {
      checkType: 'SPF',
      execute: jest.fn().mockResolvedValue({
        checkType: 'SPF',
        category: 'SECURITY',
        logicalStatus: 'PASS',
        severity: 'LOW',
        observedValue: 'v=spf1 -all',
        expectedCondition: 'Valid SPF',
        evidence: { allQualifier: '-' },
        source: 'dns',
        observedAt: new Date(),
        explanation: 'SPF ok.',
        recommendationCode: null,
        errorReason: null,
        checkerVersion: '1.0.0',
        dnsRecords: [],
      }),
    };
    const service = new ScanRecheckService(
      [spfChecker],
      {} as DkimChecker,
      new ScoringService(),
      createPrismaMock().prisma,
      allowAllRateLimit,
    );
    const base = {
      category: 'SECURITY',
      observedValue: null,
      expectedCondition: null,
      recommendationCode: null,
      errorReason: null,
    };
    const res = await service.recheckSingleCheck({
      scanId: 'scan-2',
      domain: 'example.com',
      checkType: 'SPF',
      rulesVersion: 'v1.2.0',
      // Deliberately differs from what a clean re-score would give (drift).
      previousScoreTotal: 73,
      previousChecks: [
        {
          ...base,
          checkType: 'MX',
          category: 'DELIVERY',
          status: 'PASS',
          evidenceSummary: null,
        },
        {
          ...base,
          checkType: 'SPF',
          status: 'PASS',
          evidenceSummary: { allQualifier: '-' },
        },
        {
          ...base,
          checkType: 'DMARC',
          status: 'PASS',
          evidenceSummary: {
            policy: 'reject',
            pct: 10,
            partialEnforcement: true,
          },
          recommendationCode: 'RAISE_DMARC_PCT',
        },
        {
          ...base,
          checkType: 'DKIM',
          status: 'SKIPPED',
          evidenceSummary: null,
        },
      ],
    });
    expect(res.outcome).toBe('ALREADY_OK');
    expect(res.scoreDelta).toBe(0);
    expect(res.newScore).toBe(73);
  });
});
