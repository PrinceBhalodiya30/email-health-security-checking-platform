import { ScoringService } from './scoring.service';
import { CheckerResult, ScannerCheckType } from '../domain/scanner.types';

function r(
  checkType: ScannerCheckType,
  logicalStatus: CheckerResult['logicalStatus'],
  extra: Partial<CheckerResult> = {},
): CheckerResult {
  return {
    checkType,
    category: 'SECURITY',
    logicalStatus,
    severity: 'LOW',
    observedValue: null,
    expectedCondition: '',
    evidence: {},
    source: 't',
    observedAt: new Date(0),
    explanation: '',
    recommendationCode: null,
    errorReason: null,
    checkerVersion: '1',
    dnsRecords: [],
    ...extra,
  };
}

const bimi = (status: CheckerResult['logicalStatus'] = 'INFO') =>
  r('BIMI', status, {
    category: 'DELIVERY',
    evidence: { informational: true, subChecks: [] },
  });

const BASE: CheckerResult[] = [
  r('MX', 'PASS', { category: 'DELIVERY' }),
  r('SPF', 'PASS'),
  r('DKIM', 'WARNING'),
  r('DMARC', 'WARNING'),
  r('MTA_STS', 'WARNING', { category: 'DELIVERY' }),
  r('TLS_RPT', 'PASS', { category: 'DELIVERY' }),
  r('DNSSEC', 'FAIL'),
  r('CAA', 'PASS'),
  r('BLOCKLISTS', 'PASS', { category: 'DELIVERY' }),
  r('LOOKALIKE_DOMAINS', 'PASS'),
  r('FORGOTTEN_SERVICES', 'PASS'),
  r('DOMAIN_EXPIRY', 'PASS'),
  r('TLS_CERTIFICATE', 'PASS'),
];

describe('BIMI never affects scoring', () => {
  const svc = new ScoringService();
  const strip = (x: ReturnType<ScoringService['calculate']>) => ({
    ...x,
    perCheckScores: x.perCheckScores.filter((p) => p.checkType !== 'BIMI'),
  });

  it.each(['v1.0.0', 'v1.1.0', 'v1.2.0'])(
    'scores are identical with and without a BIMI result (%s)',
    (rules) => {
      const without = svc.calculate(BASE, rules, new Date(0));
      const withBimi = svc.calculate([...BASE, bimi()], rules, new Date(0));
      expect(strip(withBimi)).toEqual(without);
    },
  );

  it('does not change counts, coverage, limitations or scan status', () => {
    const a = svc.calculate(BASE, 'v1.2.0', new Date(0));
    const b = svc.calculate([...BASE, bimi()], 'v1.2.0', new Date(0));
    expect(b.totalChecksCount).toBe(a.totalChecksCount);
    expect(b.assessmentCoveragePercent).toBe(a.assessmentCoveragePercent);
    expect(b.assessedCount).toBe(a.assessedCount);
    expect(b.limitations).toEqual(a.limitations);
    expect(b.finalScanStatus).toBe(a.finalScanStatus);
    expect(b.scoreTotal).toBe(a.scoreTotal);
    expect(b.grade).toBe(a.grade);
  });

  it('records BIMI as unscored: null score, excluded from the score', () => {
    const entry = svc
      .calculate([...BASE, bimi()], 'v1.2.0', new Date(0))
      .perCheckScores.find((p) => p.checkType === 'BIMI');
    expect(entry).toMatchObject({
      dbStatus: 'INFO',
      score: null,
      includedInScore: false,
    });
  });

  it('a BIMI result alone cannot make a scan PARTIAL (even if it were an ERROR/NOT_ASSESSED look-alike)', () => {
    const a = svc.calculate(BASE, 'v1.2.0', new Date(0));
    expect(
      svc.calculate([...BASE, bimi()], 'v1.2.0', new Date(0)).finalScanStatus,
    ).toBe(a.finalScanStatus);
  });
});
