import { DomainChecker } from '../domain/checker.interface';
import { DkimChecker } from '../infrastructure/checkers/dkim.checker';
import { ScanRecheckService } from './scan-recheck.service';
import { ScoringService } from './scoring.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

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
