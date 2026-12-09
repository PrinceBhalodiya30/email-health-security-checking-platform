import { DomainChecker } from '../domain/checker.interface';
import { DkimChecker } from '../infrastructure/checkers/dkim.checker';
import { ScanRecheckService } from './scan-recheck.service';
import { ScoringService } from './scoring.service';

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
      ],
    });

    expect(res.outcome).toBe('NOT_YET');
    expect(res.newScore).toBe(59);
    expect(res.scoreDelta).toBe(0);
  });
});
