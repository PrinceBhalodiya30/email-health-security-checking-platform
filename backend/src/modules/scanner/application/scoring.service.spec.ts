import { CheckerResult, ScannerCheckType } from '../domain/scanner.types';
import {
  CURRENT_SCORING_RULES_VERSION,
  gradeForScore,
  resolveScoringRulesVersion,
  ScoringService,
} from './scoring.service';

function makeResult(
  checkType: ScannerCheckType,
  logicalStatus: CheckerResult['logicalStatus'],
): CheckerResult {
  return {
    checkType,
    category:
      checkType === 'MX' ||
      checkType === 'BLOCKLISTS' ||
      checkType === 'MTA_STS' ||
      checkType === 'TLS_RPT'
        ? 'DELIVERY'
        : 'SECURITY',
    logicalStatus,
    severity: 'LOW',
    observedValue: 'test',
    expectedCondition: 'test',
    evidence: {},
    source: 'test',
    observedAt: new Date('2026-11-30T12:00:00Z'),
    explanation: 'test',
    recommendationCode: null,
    errorReason:
      logicalStatus === 'NOT_ASSESSED' || logicalStatus === 'ERROR'
        ? 'unavailable'
        : null,
    checkerVersion: '1.0.0',
    dnsRecords: [],
  };
}

describe('ScoringService', () => {
  it('uses the current version for the old default and preserves explicit overrides', () => {
    expect(resolveScoringRulesVersion()).toBe(CURRENT_SCORING_RULES_VERSION);
    expect(resolveScoringRulesVersion('v1.1.0')).toBe(
      CURRENT_SCORING_RULES_VERSION,
    );
    expect(resolveScoringRulesVersion('v1.0.0')).toBe('v1.0.0');
    expect(resolveScoringRulesVersion('custom-version')).toBe('custom-version');

    const report = new ScoringService().calculate(
      [
        makeResult('MX', 'PASS'),
        makeResult('SPF', 'PASS'),
        makeResult('DMARC', 'PASS'),
      ],
      'v1.1.0',
    );
    expect(report.rulesVersion).toBe(CURRENT_SCORING_RULES_VERSION);
  });

  const service = new ScoringService();

  it('produces identical deterministic scores for identical inputs and version', () => {
    const inputs = [
      makeResult('MX', 'PASS'),
      makeResult('SPF', 'PASS'),
      makeResult('DMARC', 'PASS'),
      makeResult('DKIM', 'NOT_ASSESSED'),
      makeResult('DNSSEC', 'NOT_ASSESSED'),
    ];

    const first = service.calculate(
      inputs,
      'v1.0.0',
      new Date('2026-11-30T12:00:00Z'),
    );
    const second = service.calculate(
      inputs,
      'v1.0.0',
      new Date('2026-11-30T12:00:00Z'),
    );

    expect(first).toEqual(second);
    expect(first.scoreTotal).toBe(100);
    expect(first.grade).toBe('A');
    expect(first.finalScanStatus).toBe('PARTIAL');
  });

  it('caps score at 59 (Grade F) when DMARC is missing (FAIL) and explains why', () => {
    const report = service.calculate(
      [
        makeResult('MX', 'PASS'),
        makeResult('SPF', 'PASS'),
        makeResult('DKIM', 'PASS'),
        makeResult('DMARC', 'FAIL'),
      ],
      'v1.1.1',
    );
    expect(report.scoreTotal).toBe(59);
    expect(report.grade).toBe('F');
    expect(
      report.limitations.some((l) => l.includes('Score capped at 59')),
    ).toBe(true);
  });

  it('caps score at 79 (Grade C) when DMARC policy is p=none and explains why', () => {
    const dmarcNone = makeResult('DMARC', 'WARNING');
    dmarcNone.evidence = { policy: 'none', tags: { p: 'none' } };
    const report = service.calculate(
      [
        makeResult('MX', 'PASS'),
        makeResult('SPF', 'PASS'),
        makeResult('DKIM', 'PASS'),
        dmarcNone,
      ],
      'v1.1.1',
    );
    expect(report.scoreTotal).toBe(79);
    expect(report.grade).toBe('C');
    expect(
      report.limitations.some((l) => l.includes('Score capped at 79')),
    ).toBe(true);
  });

  it('does not cap DMARC quarantine or reject policies', () => {
    const dmarcQuarantine = makeResult('DMARC', 'PASS');
    dmarcQuarantine.evidence = {
      policy: 'quarantine',
      tags: { p: 'quarantine' },
    };
    const report = service.calculate(
      [
        makeResult('MX', 'PASS'),
        makeResult('SPF', 'PASS'),
        makeResult('DKIM', 'PASS'),
        dmarcQuarantine,
      ],
      'v1.1.1',
    );
    expect(report.scoreTotal).toBe(100);
    expect(report.grade).toBe('A');
  });

  it('conservatively caps unknown DMARC lookup results instead of treating errors as missing records', () => {
    const dmarcError = makeResult('DMARC', 'ERROR');
    dmarcError.errorReason = 'DNS SERVFAIL';
    const report = service.calculate(
      [
        makeResult('MX', 'PASS'),
        makeResult('SPF', 'PASS'),
        makeResult('DKIM', 'PASS'),
        dmarcError,
      ],
      'v1.1.1',
    );

    expect(report.scoreTotal).toBeNull();
    expect(report.grade).toBeNull();
    expect(report.limitations.some((l) => l.includes('UNKNOWN/ERROR'))).toBe(
      true,
    );
  });

  it('does not penalise or reward partial blocklist coverage (WARNING)', () => {
    const base = [
      makeResult('MX', 'PASS'),
      makeResult('SPF', 'PASS'),
      makeResult('DKIM', 'PASS'),
      makeResult('DMARC', 'PASS'),
    ];
    const partial = service.calculate(
      [...base, makeResult('BLOCKLISTS', 'WARNING')],
      'v1.1.1',
    );
    const without = service.calculate(base, 'v1.1.1');
    expect(partial.scoreTotal).toBe(without.scoreTotal);
  });

  it('does not penalise NOT_ASSESSED or ERROR checks as failures', () => {
    const withPassOnly = service.calculate(
      [
        makeResult('MX', 'PASS'),
        makeResult('SPF', 'PASS'),
        makeResult('DMARC', 'PASS'),
      ],
      'v1.0.0',
    );

    const withUnassessedAndErrors = service.calculate(
      [
        makeResult('MX', 'PASS'),
        makeResult('SPF', 'PASS'),
        makeResult('DMARC', 'PASS'),
        makeResult('DKIM', 'NOT_ASSESSED'),
        makeResult('BLOCKLISTS', 'NOT_ASSESSED'),
        makeResult('DOMAIN_EXPIRY', 'ERROR'),
      ],
      'v1.0.0',
    );

    expect(withUnassessedAndErrors.scoreTotal).toBe(withPassOnly.scoreTotal);
    expect(withUnassessedAndErrors.scoreDelivery).toBe(100);
    expect(withUnassessedAndErrors.scoreSecurity).toBe(100);
    expect(withUnassessedAndErrors.limitations).toHaveLength(3);
  });

  it('returns null total score when fewer than 2 core checks are assessed', () => {
    const report = service.calculate(
      [
        makeResult('MX', 'PASS'),
        makeResult('SPF', 'ERROR'),
        makeResult('DMARC', 'ERROR'),
      ],
      'v1.0.0',
    );

    expect(report.scoreTotal).toBeNull();
    expect(report.grade).toBeNull();
    expect(report.finalScanStatus).toBe('PARTIAL');
  });

  it('returns FAILED when zero checks were assessed', () => {
    const report = service.calculate(
      [makeResult('MX', 'ERROR'), makeResult('SPF', 'NOT_ASSESSED')],
      'v1.0.0',
    );

    expect(report.scoreTotal).toBeNull();
    expect(report.finalScanStatus).toBe('FAILED');
  });

  it('matches PostgreSQL grade_for_score cutoffs', () => {
    expect(gradeForScore(null)).toBeNull();
    expect(gradeForScore(95)).toBe('A');
    expect(gradeForScore(85)).toBe('B');
    expect(gradeForScore(75)).toBe('C');
    expect(gradeForScore(65)).toBe('D');
    expect(gradeForScore(55)).toBe('E');
    expect(gradeForScore(40)).toBe('F');
  });

  it('computes assessmentCoveragePercent accurately', () => {
    const report = service.calculate(
      [
        makeResult('MX', 'PASS'),
        makeResult('SPF', 'PASS'),
        makeResult('DMARC', 'PASS'),
        makeResult('DKIM', 'NOT_ASSESSED'),
      ],
      'v1.0.0',
    );

    expect(report.assessedCount).toBe(3);
    expect(report.totalChecksCount).toBe(4);
    expect(report.assessmentCoveragePercent).toBe(75);
  });

  it('does not penalise INFO checks or emit spurious error limitations', () => {
    const report = service.calculate(
      [
        makeResult('MX', 'PASS'),
        makeResult('SPF', 'PASS'),
        makeResult('DMARC', 'PASS'),
        makeResult('LOOKALIKE_DOMAINS', 'INFO'),
      ],
      'v1.0.0',
    );

    expect(report.scoreTotal).toBe(100);
    expect(report.scoreSecurity).toBe(100);
    expect(report.scoreDelivery).toBe(100);
    expect(report.limitations).toHaveLength(0);
    expect(report.assessmentCoveragePercent).toBe(75);
  });

  it('counts SPF, DKIM, and DMARC toward both Delivery and Security without double-counting total', () => {
    const report = service.calculate(
      [
        makeResult('MX', 'PASS'), // Delivery only: 30/30
        makeResult('SPF', 'FAIL'), // Both: 0/25
        makeResult('DKIM', 'PASS'), // Both: 20/20
        makeResult('DMARC', 'PASS'), // Both: 30/30
      ],
      'v1.0.0',
    );

    // Delivery: (20 + 0 + 14 + 20) / (20 + 16 + 14 + 20) = 54 / 70 = 77
    expect(report.scoreDelivery).toBe(77);
    // Security: (0 + 14 + 20) / (16 + 14 + 20) = 34 / 50 = 68
    expect(report.scoreSecurity).toBe(68);
    // Total: (20 + 0 + 14 + 20) / (20 + 16 + 14 + 20) = 54 / 70 = 77
    expect(report.scoreTotal).toBe(77);
  });

  it('keeps scan COMPLETE when only DKIM or DOMAIN_EXPIRY could not be assessed', () => {
    const report = service.calculate(
      [
        makeResult('MX', 'PASS'),
        makeResult('SPF', 'PASS'),
        makeResult('DMARC', 'PASS'),
        makeResult('DKIM', 'NOT_ASSESSED'),
        makeResult('DOMAIN_EXPIRY', 'ERROR'),
        makeResult('CAA', 'PASS'),
        makeResult('DNSSEC', 'PASS'),
        makeResult('MTA_STS', 'PASS'),
        makeResult('TLS_RPT', 'PASS'),
        makeResult('BLOCKLISTS', 'PASS'),
        makeResult('FORGOTTEN_SERVICES', 'PASS'),
        makeResult('LOOKALIKE_DOMAINS', 'PASS'),
      ],
      'v1.0.0',
    );

    expect(report.finalScanStatus).toBe('COMPLETE');
    expect(report.scoreTotal).toBe(100);
    expect(report.grade).toBe('A');
  });

  it('keeps intentional no-email Null MX scans COMPLETE and marks scoreDelivery null', () => {
    const nullMxResult: CheckerResult = {
      ...makeResult('MX', 'PASS'),
      evidence: { nullMx: true, intentionalNoEmailDomain: true },
    };
    const report = service.calculate(
      [
        nullMxResult,
        makeResult('SPF', 'PASS'),
        makeResult('DMARC', 'PASS'),
        makeResult('DKIM', 'PASS'),
        makeResult('MTA_STS', 'NOT_ASSESSED'),
        makeResult('TLS_RPT', 'NOT_ASSESSED'),
        makeResult('BLOCKLISTS', 'NOT_ASSESSED'),
        makeResult('CAA', 'PASS'),
        makeResult('DNSSEC', 'PASS'),
        makeResult('DOMAIN_EXPIRY', 'PASS'),
        makeResult('FORGOTTEN_SERVICES', 'PASS'),
        makeResult('LOOKALIKE_DOMAINS', 'PASS'),
      ],
      'v1.0.0',
    );

    expect(report.finalScanStatus).toBe('COMPLETE');
    expect(report.scoreDelivery).toBeNull();
    expect(report.scoreTotal).toBe(100);
  });

  it('keeps no-MX domain COMPLETE and computes scoreDelivery: 0 (not null)', () => {
    const report = service.calculate(
      [
        makeResult('MX', 'FAIL'),
        makeResult('SPF', 'FAIL'),
        makeResult('DMARC', 'FAIL'),
        makeResult('DKIM', 'NOT_ASSESSED'),
        makeResult('MTA_STS', 'NOT_ASSESSED'),
        makeResult('TLS_RPT', 'NOT_ASSESSED'),
        makeResult('BLOCKLISTS', 'NOT_ASSESSED'),
        makeResult('CAA', 'WARNING'),
        makeResult('DNSSEC', 'WARNING'),
        makeResult('DOMAIN_EXPIRY', 'PASS'),
        makeResult('FORGOTTEN_SERVICES', 'PASS'),
        makeResult('LOOKALIKE_DOMAINS', 'INFO'),
      ],
      'v1.0.0',
    );

    expect(report.finalScanStatus).toBe('COMPLETE');
    expect(report.scoreDelivery).toBe(0);
    expect(report.scoreTotal).toBe(13);
  });

  it('returns null for scoreDelivery and scoreSecurity when MX, SPF, DKIM, and DMARC all error', () => {
    const report = service.calculate(
      [
        makeResult('MX', 'ERROR'),
        makeResult('SPF', 'ERROR'),
        makeResult('DKIM', 'ERROR'),
        makeResult('DMARC', 'ERROR'),
        makeResult('MTA_STS', 'ERROR'),
        makeResult('TLS_RPT', 'ERROR'),
        makeResult('DNSSEC', 'ERROR'),
        makeResult('CAA', 'ERROR'),
        makeResult('BLOCKLISTS', 'ERROR'),
        makeResult('LOOKALIKE_DOMAINS', 'ERROR'),
        makeResult('FORGOTTEN_SERVICES', 'ERROR'),
        makeResult('DOMAIN_EXPIRY', 'ERROR'),
      ],
      'v1.0.0',
    );

    expect(report.scoreTotal).toBeNull();
    expect(report.scoreDelivery).toBeNull();
    expect(report.scoreSecurity).toBeNull();
    expect(report.grade).toBeNull();
    expect(report.limitations).toContain(
      "We couldn't reach DNS, please try again",
    );
  });

  it('withholds overall score and grade when only DMARC errors (partial timeout)', () => {
    const report = service.calculate(
      [
        makeResult('MX', 'PASS'),
        makeResult('SPF', 'PASS'),
        makeResult('DKIM', 'PASS'),
        makeResult('DMARC', 'ERROR'),
        makeResult('BLOCKLISTS', 'PASS'),
        makeResult('DOMAIN_EXPIRY', 'PASS'),
        makeResult('FORGOTTEN_SERVICES', 'PASS'),
        makeResult('LOOKALIKE_DOMAINS', 'PASS'),
      ],
      'v1.0.0',
    );

    expect(report.finalScanStatus).toBe('PARTIAL');
    expect(report.scoreTotal).toBeNull();
    expect(report.grade).toBeNull();
    expect(report.limitations.some((l) => l.includes('withheld'))).toBe(true);
  });

  it('emits distinct NXDOMAIN message when domain does not exist', () => {
    const nxResult: CheckerResult = {
      ...makeResult('MX', 'NOT_ASSESSED'),
      evidence: { nxdomain: true },
    };
    const report = service.calculate([nxResult], 'v1.0.0');

    expect(report.finalScanStatus).toBe('FAILED');
    expect(report.limitations).toContain("This domain doesn't exist");
  });

  describe('v1.1.x outcome-specific scoring rules', () => {
    it('awards no MTA-STS points when policy mode is none', () => {
      const report = service.calculate(
        [
          makeResult('MX', 'PASS'),
          makeResult('SPF', 'PASS'),
          makeResult('DMARC', 'PASS'),
          {
            ...makeResult('MTA_STS', 'WARNING'),
            evidence: {
              dnsTxt: 'v=STSv1; id=123',
              policyFetched: true,
              policy: { version: 'STSv1', mode: 'none' },
            },
            explanation:
              "Your MTA-STS policy is switched off (mode: none), so it doesn't protect your mail.",
          },
        ],
        CURRENT_SCORING_RULES_VERSION,
      );

      expect(
        report.perCheckScores.find((c) => c.checkType === 'MTA_STS'),
      ).toMatchObject({
        dbStatus: 'WARN',
        score: 0,
        maxScore: 4,
        includedInScore: true,
      });
    });

    it('scores CAA reporting-only records at zero and issuer restrictions at two', () => {
      const iodefOnlyReport = service.calculate(
        [
          makeResult('MX', 'PASS'),
          makeResult('SPF', 'PASS'),
          makeResult('DMARC', 'PASS'),
          {
            ...makeResult('CAA', 'WARNING'),
            evidence: { iodefOnly: true },
            explanation:
              "Your CAA record only gives a reporting address. It doesn't limit which companies can issue certificates for your domain.",
          },
        ],
        CURRENT_SCORING_RULES_VERSION,
      );
      expect(
        iodefOnlyReport.perCheckScores.find((c) => c.checkType === 'CAA'),
      ).toMatchObject({
        dbStatus: 'WARN',
        score: 0,
        maxScore: 2,
        includedInScore: true,
      });

      const restrictedReport = service.calculate(
        [
          makeResult('MX', 'PASS'),
          makeResult('SPF', 'PASS'),
          makeResult('DMARC', 'PASS'),
          {
            ...makeResult('CAA', 'PASS'),
            evidence: { records: [{ issue: 'letsencrypt.org' }] },
          },
        ],
        CURRENT_SCORING_RULES_VERSION,
      );
      expect(
        restrictedReport.perCheckScores.find((c) => c.checkType === 'CAA'),
      ).toMatchObject({
        dbStatus: 'PASS',
        score: 2,
        maxScore: 2,
        includedInScore: true,
      });
    });

    it('awards 0 points for missing MTA_STS, unsigned DNSSEC, and missing CAA while preserving WARN status', () => {
      const mtaMissing: CheckerResult = {
        ...makeResult('MTA_STS', 'WARNING'),
        recommendationCode: 'ADD_MTA_STS',
        evidence: { dnsTxt: null, policyFetched: false },
      };
      const dnssecUnsigned: CheckerResult = {
        ...makeResult('DNSSEC', 'WARNING'),
        recommendationCode: 'ENABLE_DNSSEC',
        evidence: { status: 'INSECURE', adFlag: false },
      };
      const caaMissing: CheckerResult = {
        ...makeResult('CAA', 'WARNING'),
        recommendationCode: 'ADD_CAA_RECORDS',
        evidence: { records: [] },
      };

      const report = service.calculate(
        [
          makeResult('MX', 'PASS'),
          makeResult('SPF', 'PASS'),
          makeResult('DMARC', 'PASS'),
          mtaMissing,
          dnssecUnsigned,
          caaMissing,
        ],
        'v1.1.0',
      );

      const mtaScore = report.perCheckScores.find(
        (c) => c.checkType === 'MTA_STS',
      );
      const dnssecScore = report.perCheckScores.find(
        (c) => c.checkType === 'DNSSEC',
      );
      const caaScore = report.perCheckScores.find((c) => c.checkType === 'CAA');

      expect(mtaScore).toMatchObject({
        dbStatus: 'WARN',
        score: 0,
        maxScore: 4,
        includedInScore: true,
      });
      expect(mtaScore?.scoreReason).toContain('MTA-STS record not found');

      expect(dnssecScore).toMatchObject({
        dbStatus: 'WARN',
        score: 0,
        maxScore: 2,
        includedInScore: true,
      });
      expect(caaScore).toMatchObject({
        dbStatus: 'WARN',
        score: 0,
        maxScore: 2,
        includedInScore: true,
      });

      // Total: (20 + 16 + 20) / (20 + 16 + 20 + 4 + 2 + 2) = 56 / 64 = 88
      expect(report.scoreTotal).toBe(88);
    });

    it('awards partial credit for MTA_STS in testing mode, full credit on PASS, and excludes ERROR/NOT_ASSESSED', () => {
      const mtaTesting: CheckerResult = {
        ...makeResult('MTA_STS', 'WARNING'),
        recommendationCode: 'ENFORCE_MTA_STS',
        evidence: {
          dnsTxt: 'v=STSv1; id=123',
          policyFetched: true,
          policy: { version: 'STSv1', mode: 'testing' },
        },
      };
      const testingReport = service.calculate(
        [
          makeResult('MX', 'PASS'),
          makeResult('SPF', 'PASS'),
          makeResult('DMARC', 'PASS'),
          mtaTesting,
        ],
        'v1.1.0',
      );
      expect(
        testingReport.perCheckScores.find((c) => c.checkType === 'MTA_STS'),
      ).toMatchObject({
        dbStatus: 'WARN',
        score: 2,
        maxScore: 4,
        includedInScore: true,
      });

      const passReport = service.calculate(
        [
          makeResult('MX', 'PASS'),
          makeResult('SPF', 'PASS'),
          makeResult('DMARC', 'PASS'),
          makeResult('MTA_STS', 'PASS'),
          makeResult('DNSSEC', 'PASS'),
          makeResult('CAA', 'PASS'),
        ],
        'v1.1.0',
      );
      expect(
        passReport.perCheckScores.find((c) => c.checkType === 'MTA_STS')?.score,
      ).toBe(4);
      expect(
        passReport.perCheckScores.find((c) => c.checkType === 'DNSSEC')?.score,
      ).toBe(2);
      expect(
        passReport.perCheckScores.find((c) => c.checkType === 'CAA')?.score,
      ).toBe(2);
      expect(passReport.scoreTotal).toBe(100);

      const errorReport = service.calculate(
        [
          makeResult('MX', 'PASS'),
          makeResult('SPF', 'PASS'),
          makeResult('DMARC', 'PASS'),
          makeResult('MTA_STS', 'ERROR'),
          makeResult('DNSSEC', 'NOT_ASSESSED'),
        ],
        'v1.1.0',
      );
      expect(
        errorReport.perCheckScores.find((c) => c.checkType === 'MTA_STS'),
      ).toMatchObject({
        dbStatus: 'ERROR',
        score: null,
        includedInScore: false,
      });
      expect(errorReport.scoreTotal).toBe(100);
      expect(errorReport.assessedCount).toBe(3);
      expect(errorReport.totalChecksCount).toBe(5);
    });

    it('excludes TLS_RPT from the score denominator as recommendation-only', () => {
      const report = service.calculate(
        [
          makeResult('MX', 'PASS'),
          makeResult('SPF', 'PASS'),
          makeResult('DMARC', 'PASS'),
          {
            ...makeResult('TLS_RPT', 'WARNING'),
            recommendationCode: 'ADD_TLS_RPT',
          },
        ],
        'v1.1.0',
      );

      expect(
        report.perCheckScores.find((c) => c.checkType === 'TLS_RPT'),
      ).toMatchObject({
        dbStatus: 'WARN',
        score: null,
        maxScore: 0,
        includedInScore: false,
      });
      expect(report.scoreTotal).toBe(100);
      expect(report.scoreDelivery).toBe(100);
      expect(report.assessedCount).toBe(4);
    });

    it('preserves v1.0.0 legacy warning ratios for historical rule compatibility', () => {
      const report = service.calculate(
        [
          makeResult('MX', 'PASS'),
          makeResult('SPF', 'PASS'),
          makeResult('DMARC', 'PASS'),
          makeResult('MTA_STS', 'WARNING'),
          makeResult('TLS_RPT', 'WARNING'),
          makeResult('DNSSEC', 'WARNING'),
          makeResult('CAA', 'WARNING'),
        ],
        'v1.0.0',
      );

      expect(
        report.perCheckScores.find((c) => c.checkType === 'MTA_STS')?.score,
      ).toBe(2);
      expect(
        report.perCheckScores.find((c) => c.checkType === 'TLS_RPT')?.score,
      ).toBe(1);
      expect(
        report.perCheckScores.find((c) => c.checkType === 'DNSSEC')?.score,
      ).toBe(1);
      expect(
        report.perCheckScores.find((c) => c.checkType === 'CAA')?.score,
      ).toBe(1);
    });

    it('sums all scored check max points to exactly 100', () => {
      const report = service.calculate(
        [
          makeResult('MX', 'PASS'),
          makeResult('BLOCKLISTS', 'PASS'),
          makeResult('MTA_STS', 'PASS'),
          makeResult('TLS_RPT', 'PASS'),
          makeResult('DMARC', 'PASS'),
          makeResult('SPF', 'PASS'),
          makeResult('DKIM', 'PASS'),
          makeResult('DNSSEC', 'PASS'),
          makeResult('CAA', 'PASS'),
          makeResult('DOMAIN_EXPIRY', 'PASS'),
          makeResult('TLS_CERTIFICATE', 'PASS'),
          makeResult('FORGOTTEN_SERVICES', 'PASS'),
          makeResult('LOOKALIKE_DOMAINS', 'PASS'),
        ],
        CURRENT_SCORING_RULES_VERSION,
      );

      const totalMaxPoints = report.perCheckScores.reduce(
        (sum, check) => sum + (check.includedInScore ? check.maxScore : 0),
        0,
      );
      expect(totalMaxPoints).toBe(100);
      expect(report.scoreTotal).toBe(100);
    });
  });
});

describe('ScoringService v1.2.0 audit regressions', () => {
  const service = new ScoringService();
  const core = (): CheckerResult[] => [
    makeResult('MX', 'PASS'),
    makeResult('SPF', 'PASS'),
    { ...makeResult('DKIM', 'PASS') },
  ];

  it('does not give full DMARC credit or Grade A to p=reject with pct=10', () => {
    const full = service.calculate(
      [
        ...core(),
        {
          ...makeResult('DMARC', 'PASS'),
          evidence: { policy: 'reject', pct: 100 },
        },
      ],
      'v1.2.0',
    );
    const partial = service.calculate(
      [
        ...core(),
        {
          ...makeResult('DMARC', 'WARNING'),
          recommendationCode: 'RAISE_DMARC_PCT',
          evidence: { policy: 'reject', pct: 10, partialEnforcement: true },
        },
      ],
      'v1.2.0',
    );
    expect(full.scoreTotal).toBe(100);
    expect(partial.scoreTotal).toBeLessThan(full.scoreTotal as number);
    expect(partial.scoreTotal).toBeLessThanOrEqual(89);
    expect(partial.grade).not.toBe('A');
    expect(
      partial.perCheckScores.find((c) => c.checkType === 'DMARC')?.scoreReason,
    ).toContain('pct=10');
  });

  it('caps a domain whose DKIM could not be verified below a verified-DKIM domain', () => {
    const dmarc = {
      ...makeResult('DMARC', 'PASS'),
      evidence: { policy: 'reject', pct: 100 },
    };
    const verified = service.calculate(
      [
        makeResult('MX', 'PASS'),
        makeResult('SPF', 'PASS'),
        dmarc,
        makeResult('DKIM', 'PASS'),
      ],
      'v1.2.0',
    );
    const unverified = service.calculate(
      [
        makeResult('MX', 'PASS'),
        makeResult('SPF', 'PASS'),
        dmarc,
        makeResult('DKIM', 'NOT_ASSESSED'),
      ],
      'v1.2.0',
    );
    expect(verified.scoreTotal).toBe(100);
    expect(unverified.scoreTotal).toBe(89);
    expect(unverified.grade).toBe('B');
    expect(unverified.limitations.join(' ')).toContain(
      'DKIM could not be verified',
    );
  });

  it('stores grade F that agrees with gradeForScore() for a DMARC failure under v1.2.0', () => {
    const report = service.calculate(
      [...core(), makeResult('DMARC', 'FAIL')],
      'v1.2.0',
    );
    expect(report.scoreTotal).toBeLessThanOrEqual(49);
    expect(report.grade).toBe('F');
    expect(gradeForScore(report.scoreTotal)).toBe('F');
  });

  it('caps a DMARC failure at 59 with forced grade F under v1.3.0 and the current version', () => {
    for (const version of ['v1.3.0', CURRENT_SCORING_RULES_VERSION]) {
      const report = service.calculate(
        [...core(), makeResult('DMARC', 'FAIL')],
        version,
      );
      expect(report.scoreTotal).toBe(59);
      expect(report.grade).toBe('F');
      expect(report.limitations.join(' ')).toContain('Score capped at 59');
    }
  });

  it('keeps legacy forced-F behaviour for scans stored under pre-1.2 rules', () => {
    const report = service.calculate(
      [...core(), makeResult('DMARC', 'FAIL')],
      'v1.1.1',
    );
    expect(report.scoreTotal).toBe(59);
    expect(report.grade).toBe('F');
  });

  it('uses the multiple-records wording only for duplicate DMARC records', () => {
    const multi = service.calculate(
      [
        ...core(),
        {
          ...makeResult('DMARC', 'FAIL'),
          recommendationCode: 'DEDUPLICATE_DMARC_RECORD',
        },
      ],
      'v1.2.0',
    );
    const missing = service.calculate(
      [...core(), makeResult('DMARC', 'FAIL')],
      'v1.2.0',
    );
    expect(multi.limitations.join(' ')).toContain('multiple DMARC records');
    expect(missing.limitations.join(' ')).toContain(
      'no DMARC record is published',
    );
    expect(missing.limitations.join(' ')).not.toContain('multiple');
  });
});
