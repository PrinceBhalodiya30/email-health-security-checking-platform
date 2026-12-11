import { Injectable } from '@nestjs/common/decorators/core/injectable.decorator';
import {
  CheckerResult,
  CheckScoreEntry,
  LogicalCheckStatus,
  mapLogicalStatusToDb,
  NormalizedScoreReport,
  ScannerCheckCategory,
  ScannerCheckType,
  ScanGrade,
} from '../domain/scanner.types';

export const CURRENT_SCORING_RULES_VERSION = 'v1.1.1';

export function resolveScoringRulesVersion(configuredVersion?: string): string {
  return !configuredVersion || configuredVersion === 'v1.1.0'
    ? CURRENT_SCORING_RULES_VERSION
    : configuredVersion;
}

function isLegacyV1Rules(rulesVersion: string): boolean {
  return rulesVersion === 'v1.0.0';
}

interface CheckWeightConfig {
  category: ScannerCheckCategory;
  maxScore: number;
  warnRatio: number;
  countsTowardDelivery?: boolean;
  countsTowardSecurity?: boolean;
}

export const CHECK_WEIGHT_TABLE: Record<ScannerCheckType, CheckWeightConfig> = {
  MX: {
    category: 'DELIVERY',
    maxScore: 20,
    warnRatio: 0.6,
    countsTowardDelivery: true,
    countsTowardSecurity: false,
  },
  BLOCKLISTS: {
    category: 'DELIVERY',
    maxScore: 8,
    warnRatio: 0.5,
    countsTowardDelivery: true,
    countsTowardSecurity: false,
  },
  MTA_STS: {
    category: 'DELIVERY',
    maxScore: 4,
    warnRatio: 0.5,
    countsTowardDelivery: true,
    countsTowardSecurity: false,
  },
  TLS_RPT: {
    category: 'DELIVERY',
    maxScore: 2,
    warnRatio: 0.5,
    countsTowardDelivery: true,
    countsTowardSecurity: false,
  },
  DMARC: {
    category: 'SECURITY',
    maxScore: 20,
    warnRatio: 0.5,
    countsTowardDelivery: true,
    countsTowardSecurity: true,
  },
  SPF: {
    category: 'SECURITY',
    maxScore: 16,
    warnRatio: 0.6,
    countsTowardDelivery: true,
    countsTowardSecurity: true,
  },
  DKIM: {
    category: 'SECURITY',
    maxScore: 14,
    warnRatio: 0.5,
    countsTowardDelivery: true,
    countsTowardSecurity: true,
  },
  DNSSEC: {
    category: 'SECURITY',
    maxScore: 2,
    warnRatio: 0.5,
    countsTowardDelivery: false,
    countsTowardSecurity: true,
  },
  CAA: {
    category: 'SECURITY',
    maxScore: 2,
    warnRatio: 0.6,
    countsTowardDelivery: false,
    countsTowardSecurity: true,
  },
  DOMAIN_EXPIRY: {
    category: 'SECURITY',
    maxScore: 4,
    warnRatio: 0.4,
    countsTowardDelivery: false,
    countsTowardSecurity: true,
  },
  TLS_CERTIFICATE: {
    category: 'SECURITY',
    maxScore: 4,
    warnRatio: 0.4,
    countsTowardDelivery: false,
    countsTowardSecurity: true,
  },
  FORGOTTEN_SERVICES: {
    category: 'SECURITY',
    maxScore: 3,
    warnRatio: 0.4,
    countsTowardDelivery: false,
    countsTowardSecurity: true,
  },
  LOOKALIKE_DOMAINS: {
    category: 'SECURITY',
    maxScore: 3,
    warnRatio: 0.6,
    countsTowardDelivery: false,
    countsTowardSecurity: true,
  },
};

const CORE_CHECK_TYPES = new Set<ScannerCheckType>(['MX', 'SPF', 'DMARC']);
const NON_BLOCKING_PARTIAL_CHECKS = new Set<ScannerCheckType>([
  'DKIM',
  'DOMAIN_EXPIRY',
]);
const MX_DEPENDENT_CHECKS = new Set<ScannerCheckType>([
  'MTA_STS',
  'TLS_RPT',
  'BLOCKLISTS',
]);

/**
 * Mirrors PostgreSQL function grade_for_score(p_score INTEGER).
 */
export function gradeForScore(score: number | null): ScanGrade | null {
  if (score === null) {
    return null;
  }
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  if (score >= 50) return 'E';
  return 'F';
}

function isAssessedStatus(status: LogicalCheckStatus): boolean {
  return status === 'PASS' || status === 'WARNING' || status === 'FAIL';
}

function computeAssessedScoreLegacy(
  logicalStatus: 'PASS' | 'WARNING' | 'FAIL',
  maxScore: number,
  warnRatio: number,
): number {
  if (logicalStatus === 'PASS') return maxScore;
  if (logicalStatus === 'WARNING') return Math.round(maxScore * warnRatio);
  return 0;
}

interface OutcomeScoreEvaluation {
  includedInScore: boolean;
  score: number | null;
  maxScore: number;
  scoreReason: string;
}

function getRecordPolicyMode(evidence: Record<string, unknown>): string | null {
  const policy = evidence?.policy;
  if (policy && typeof policy === 'object' && !Array.isArray(policy)) {
    const mode = (policy as Record<string, unknown>).mode;
    return typeof mode === 'string' ? mode.toLowerCase() : null;
  }
  return null;
}

function evaluateMtaStsWarning(
  result: CheckerResult,
  maxScore: number,
  warnRatio: number,
): { score: number; scoreReason: string } {
  const rec = result.recommendationCode;
  const evidence = result.evidence ?? {};

  if (rec === 'ADD_MTA_STS' || evidence.dnsTxt === null) {
    return {
      score: 0,
      scoreReason:
        'MTA-STS record not found — no points awarded for this check.',
    };
  }

  if (
    rec === 'FIX_MTA_STS_POLICY_HOST' ||
    evidence.policyFetched === false ||
    result.explanation.includes('different mail servers')
  ) {
    return {
      score: 0,
      scoreReason:
        'MTA-STS policy is invalid or misconfigured — no points awarded for this check.',
    };
  }

  const mode = getRecordPolicyMode(evidence);
  if (mode === 'none') {
    return {
      score: 0,
      scoreReason:
        'MTA-STS policy is switched off (mode: none) — no points awarded for this check.',
    };
  }

  if (rec === 'ENFORCE_MTA_STS' || mode === 'testing') {
    return {
      score: Math.round(maxScore * warnRatio),
      scoreReason:
        'MTA-STS is configured in testing mode — partial points awarded until enforced.',
    };
  }

  if (evidence.policyFetched === true) {
    return {
      score: Math.round(maxScore * warnRatio),
      scoreReason:
        'MTA-STS policy is active with a minor configuration warning — partial points awarded.',
    };
  }

  return {
    score: 0,
    scoreReason:
      'MTA-STS protection could not be confirmed — no points awarded for this check.',
  };
}

function evaluateV1_1OutcomeScore(
  result: CheckerResult,
  weight: CheckWeightConfig,
): OutcomeScoreEvaluation {
  if (result.checkType === 'TLS_RPT') {
    return {
      includedInScore: false,
      score: null,
      maxScore: 0,
      scoreReason:
        'TLS-RPT is a reporting improvement and is not included in the score.',
    };
  }

  if (result.logicalStatus === 'PASS') {
    return {
      includedInScore: true,
      score: weight.maxScore,
      maxScore: weight.maxScore,
      scoreReason: 'Check passed — full points awarded.',
    };
  }

  if (result.logicalStatus === 'FAIL') {
    return {
      includedInScore: true,
      score: 0,
      maxScore: weight.maxScore,
      scoreReason: 'Check failed — no points awarded.',
    };
  }

  // WARNING: outcome-specific rules
  switch (result.checkType) {
    case 'BLOCKLISTS':
      // WARNING here means incomplete provider coverage (no listing found).
      // A provider outage must not cost the customer points, but the check is
      // not scored as a clean pass either.
      return {
        includedInScore: false,
        score: null,
        maxScore: 0,
        scoreReason:
          'Some blocklist providers were unavailable; coverage is incomplete, so this check is not scored.',
      };
    case 'MTA_STS': {
      const mta = evaluateMtaStsWarning(
        result,
        weight.maxScore,
        weight.warnRatio,
      );
      return {
        includedInScore: true,
        score: mta.score,
        maxScore: weight.maxScore,
        scoreReason: mta.scoreReason,
      };
    }
    case 'DNSSEC':
      return {
        includedInScore: true,
        score: 0,
        maxScore: weight.maxScore,
        scoreReason:
          'Domain is not DNSSEC-signed — no points awarded for this check.',
      };
    case 'CAA':
      return {
        includedInScore: true,
        score: 0,
        maxScore: weight.maxScore,
        scoreReason: 'No CAA records found — no points awarded for this check.',
      };
    case 'DMARC':
      if (result.recommendationCode === 'ADD_DMARC_RECORD') {
        return {
          includedInScore: true,
          score: 0,
          maxScore: weight.maxScore,
          scoreReason:
            'DMARC record not found — no points awarded for this check.',
        };
      }
      return {
        includedInScore: true,
        score: Math.round(weight.maxScore * weight.warnRatio),
        maxScore: weight.maxScore,
        scoreReason:
          'DMARC record is present in monitoring or partial mode — partial points awarded.',
      };
    case 'SPF':
      if (result.recommendationCode === 'ADD_SPF_RECORD') {
        return {
          includedInScore: true,
          score: 0,
          maxScore: weight.maxScore,
          scoreReason:
            'SPF record not found — no points awarded for this check.',
        };
      }
      return {
        includedInScore: true,
        score: Math.round(weight.maxScore * weight.warnRatio),
        maxScore: weight.maxScore,
        scoreReason:
          'SPF record is present with a permissive or suboptimal configuration — partial points awarded.',
      };
    default:
      return {
        includedInScore: true,
        score: Math.round(weight.maxScore * weight.warnRatio),
        maxScore: weight.maxScore,
        scoreReason:
          'Partial configuration or warning detected — partial points awarded.',
      };
  }
}

function resolveFinalScanStatus(
  assessedCount: number,
  errorCount: number,
  notAssessedCount: number,
  hasSufficientCoreEvidence: boolean,
  scoreTotal: number | null,
): 'COMPLETE' | 'PARTIAL' | 'FAILED' {
  if (assessedCount === 0) {
    return 'FAILED';
  }
  if (
    errorCount > 0 ||
    notAssessedCount > 0 ||
    !hasSufficientCoreEvidence ||
    scoreTotal === null
  ) {
    return 'PARTIAL';
  }
  return 'COMPLETE';
}

export class ScoringService {
  calculate(
    results: CheckerResult[],
    rulesVersion: string,
    now: Date = new Date(),
  ): NormalizedScoreReport {
    const effectiveRulesVersion = resolveScoringRulesVersion(rulesVersion);
    const mxResult = results.find((r) => r.checkType === 'MX');
    const isNoOrNullMx =
      mxResult !== undefined &&
      (mxResult.logicalStatus === 'FAIL' || mxResult.evidence?.nullMx === true);
    const isIntentionalNoEmailDomain =
      mxResult?.evidence?.intentionalNoEmailDomain === true;
    const allCoreFourErrored = ['MX', 'SPF', 'DKIM', 'DMARC'].every(
      (type) =>
        results.find((r) => r.checkType === type)?.logicalStatus === 'ERROR',
    );

    const {
      perCheckScores,
      limitations,
      deliveryEarned,
      deliveryMax,
      securityEarned,
      securityMax,
      totalEarned,
      totalMax,
      assessedCoreCount,
      assessedCount,
      notAssessedCount,
      errorCount,
      blockingNotAssessedCount,
      blockingErrorCount,
    } = this.evaluateResults(results, isNoOrNullMx, effectiveRulesVersion);

    const scoreDelivery =
      !allCoreFourErrored && !isIntentionalNoEmailDomain && deliveryMax > 0
        ? Math.round((deliveryEarned / deliveryMax) * 100)
        : null;
    const scoreSecurity =
      !allCoreFourErrored && securityMax > 0
        ? Math.round((securityEarned / securityMax) * 100)
        : null;

    const coreErrored = ['MX', 'SPF', 'DMARC'].filter(
      (type) =>
        results.find((r) => r.checkType === type)?.logicalStatus === 'ERROR',
    );
    const hasCoreError = coreErrored.length > 0;
    const isNxdomain = results.some((r) => r.evidence?.nxdomain === true);

    // Require at least 2 core checks (MX, SPF, DMARC) AND no core check errors to present a reliable grade
    const hasSufficientCoreEvidence =
      assessedCoreCount >= 2 && totalMax > 0 && !hasCoreError;
    let scoreTotal = hasSufficientCoreEvidence
      ? Math.round((totalEarned / totalMax) * 100)
      : null;
    let grade = gradeForScore(scoreTotal);
    const dmarcLookupError = results.find((r) => r.checkType === 'DMARC');
    if (
      scoreTotal === null &&
      (dmarcLookupError?.logicalStatus === 'ERROR' ||
        dmarcLookupError?.logicalStatus === 'NOT_ASSESSED')
    ) {
      limitations.push(
        'DMARC result is UNKNOWN/ERROR and is not proof that no DMARC record exists. An overall score is withheld until the lookup can be assessed.',
      );
    }

    if (scoreTotal !== null) {
      const dmarcResult = results.find((r) => r.checkType === 'DMARC');
      const rawPolicy =
        dmarcResult?.evidence && typeof dmarcResult.evidence.policy === 'string'
          ? dmarcResult.evidence.policy.toLowerCase()
          : null;
      const tagsPolicy =
        dmarcResult?.evidence?.tags &&
        typeof dmarcResult.evidence.tags === 'object' &&
        !Array.isArray(dmarcResult.evidence.tags) &&
        typeof (dmarcResult.evidence.tags as Record<string, unknown>).p ===
          'string'
          ? String(
              (dmarcResult.evidence.tags as Record<string, unknown>).p,
            ).toLowerCase()
          : null;
      const effectiveDmarcPolicy = rawPolicy ?? tagsPolicy;

      if (dmarcResult?.logicalStatus === 'FAIL') {
        if (scoreTotal > 59) {
          scoreTotal = 59;
        }
        grade = 'F';
        limitations.push(
          'Score capped at 59 (Grade F) because no DMARC record is published — anyone can spoof this domain.',
        );
      } else if (
        dmarcResult?.logicalStatus === 'ERROR' ||
        dmarcResult?.logicalStatus === 'NOT_ASSESSED'
      ) {
        if (scoreTotal > 59) {
          scoreTotal = 59;
        }
        grade = 'F';
        limitations.push(
          'Score is conservatively capped at 59 (Grade F) because DMARC could not be determined. The result is UNKNOWN/ERROR, not proof that no DMARC record exists.',
        );
      } else if (effectiveDmarcPolicy === 'none') {
        if (scoreTotal > 79) {
          scoreTotal = 79;
        }
        grade = gradeForScore(scoreTotal);
        limitations.push(
          'Score capped at 79 (Grade C) because DMARC policy is p=none (monitoring only) — unauthorized senders are not blocked yet.',
        );
      }
    }

    if (assessedCount === 0) {
      limitations.push(
        isNxdomain
          ? "This domain doesn't exist"
          : "We couldn't reach DNS, please try again",
      );
    } else if (hasCoreError) {
      limitations.push(
        `Core check(s) errored (${coreErrored.join(', ')}); overall score and grade are withheld until all core checks complete.`,
      );
    } else if (!hasSufficientCoreEvidence) {
      limitations.push(
        'Insufficient core DNS checks completed (MX, SPF, DMARC) to compute a reliable overall score.',
      );
    }

    const finalScanStatus = resolveFinalScanStatus(
      assessedCount,
      blockingErrorCount,
      blockingNotAssessedCount,
      hasSufficientCoreEvidence,
      scoreTotal,
    );

    const assessmentCoveragePercent =
      results.length > 0
        ? Math.round((assessedCount / results.length) * 100)
        : 0;

    return {
      rulesVersion: effectiveRulesVersion,
      calculatedAt: now,
      scoreTotal,
      scoreDelivery,
      scoreSecurity,
      grade,
      finalScanStatus,
      assessedCount,
      totalChecksCount: results.length,
      assessmentCoveragePercent,
      notAssessedCount,
      errorCount,
      limitations,
      perCheckScores,
    };
  }

  private evaluateResults(
    results: CheckerResult[],
    isNoOrNullMx: boolean,
    rulesVersion: string,
  ) {
    const state = {
      perCheckScores: [] as CheckScoreEntry[],
      limitations: [] as string[],
      deliveryEarned: 0,
      deliveryMax: 0,
      securityEarned: 0,
      securityMax: 0,
      totalEarned: 0,
      totalMax: 0,
      assessedCoreCount: 0,
      assessedCount: 0,
      notAssessedCount: 0,
      errorCount: 0,
      blockingNotAssessedCount: 0,
      blockingErrorCount: 0,
    };

    for (const result of results) {
      this.accumulateCheckResult(result, isNoOrNullMx, rulesVersion, state);
    }

    return state;
  }

  private accumulateCheckResult(
    result: CheckerResult,
    isNoOrNullMx: boolean,
    rulesVersion: string,
    state: {
      perCheckScores: CheckScoreEntry[];
      limitations: string[];
      deliveryEarned: number;
      deliveryMax: number;
      securityEarned: number;
      securityMax: number;
      totalEarned: number;
      totalMax: number;
      assessedCoreCount: number;
      assessedCount: number;
      notAssessedCount: number;
      errorCount: number;
      blockingNotAssessedCount: number;
      blockingErrorCount: number;
    },
  ): void {
    const weight = CHECK_WEIGHT_TABLE[result.checkType];
    const assessed = isAssessedStatus(result.logicalStatus);
    const legacyRules = isLegacyV1Rules(rulesVersion);
    let score: number | null = null;
    let maxScore = weight.maxScore;
    let includedInScore = assessed;
    let scoreReason: string | null = null;

    if (assessed) {
      if (legacyRules) {
        score = this.recordAssessedLegacy(result, weight, state);
      } else {
        const outcome = this.recordAssessedV1_1(result, weight, state);
        score = outcome.score;
        maxScore = outcome.maxScore;
        includedInScore = outcome.includedInScore;
        scoreReason = outcome.scoreReason;
      }
    } else {
      this.recordUnassessed(result, isNoOrNullMx, state);
      if (!legacyRules) {
        if (result.logicalStatus === 'INFO') {
          scoreReason = 'Informational check — not included in the score.';
        } else if (result.logicalStatus === 'NOT_ASSESSED') {
          scoreReason =
            'Check was not assessed and is excluded from the score denominator.';
        } else if (result.logicalStatus === 'ERROR') {
          scoreReason =
            'Check encountered a technical error and is excluded from the score denominator.';
        }
      }
    }

    state.perCheckScores.push({
      checkType: result.checkType,
      category: weight.category,
      dbStatus: mapLogicalStatusToDb(result.logicalStatus),
      score,
      maxScore,
      includedInScore,
      ...(scoreReason !== null ? { scoreReason } : {}),
    });
  }

  private recordAssessedLegacy(
    result: CheckerResult,
    weight: CheckWeightConfig,
    state: {
      deliveryEarned: number;
      deliveryMax: number;
      securityEarned: number;
      securityMax: number;
      totalEarned: number;
      totalMax: number;
      assessedCoreCount: number;
      assessedCount: number;
    },
  ): number {
    state.assessedCount += 1;
    if (CORE_CHECK_TYPES.has(result.checkType)) {
      state.assessedCoreCount += 1;
    }
    const score = computeAssessedScoreLegacy(
      result.logicalStatus as 'PASS' | 'WARNING' | 'FAIL',
      weight.maxScore,
      weight.warnRatio,
    );
    state.totalEarned += score;
    state.totalMax += weight.maxScore;
    if (weight.countsTowardDelivery ?? weight.category === 'DELIVERY') {
      state.deliveryEarned += score;
      state.deliveryMax += weight.maxScore;
    }
    if (weight.countsTowardSecurity ?? weight.category === 'SECURITY') {
      state.securityEarned += score;
      state.securityMax += weight.maxScore;
    }
    return score;
  }

  private recordAssessedV1_1(
    result: CheckerResult,
    weight: CheckWeightConfig,
    state: {
      deliveryEarned: number;
      deliveryMax: number;
      securityEarned: number;
      securityMax: number;
      totalEarned: number;
      totalMax: number;
      assessedCoreCount: number;
      assessedCount: number;
    },
  ): OutcomeScoreEvaluation {
    state.assessedCount += 1;
    if (CORE_CHECK_TYPES.has(result.checkType)) {
      state.assessedCoreCount += 1;
    }
    const outcome = evaluateV1_1OutcomeScore(result, weight);
    if (outcome.includedInScore && outcome.score !== null) {
      state.totalEarned += outcome.score;
      state.totalMax += outcome.maxScore;
      if (weight.countsTowardDelivery ?? weight.category === 'DELIVERY') {
        state.deliveryEarned += outcome.score;
        state.deliveryMax += outcome.maxScore;
      }
      if (weight.countsTowardSecurity ?? weight.category === 'SECURITY') {
        state.securityEarned += outcome.score;
        state.securityMax += outcome.maxScore;
      }
    }
    return outcome;
  }

  private recordUnassessed(
    result: CheckerResult,
    isNoOrNullMx: boolean,
    state: {
      limitations: string[];
      notAssessedCount: number;
      errorCount: number;
      blockingNotAssessedCount: number;
      blockingErrorCount: number;
    },
  ): void {
    const reason = result.errorReason ?? result.explanation;
    if (result.logicalStatus === 'NOT_ASSESSED') {
      state.notAssessedCount += 1;
      if (this.isBlockingNotAssessed(result.checkType, isNoOrNullMx)) {
        state.blockingNotAssessedCount += 1;
      }
      state.limitations.push(
        `${result.checkType} was not assessed (${reason})`,
      );
      return;
    }
    if (result.logicalStatus === 'ERROR') {
      state.errorCount += 1;
      if (!NON_BLOCKING_PARTIAL_CHECKS.has(result.checkType)) {
        state.blockingErrorCount += 1;
      }
      state.limitations.push(
        `${result.checkType} encountered a technical error (${reason})`,
      );
    }
  }

  private isBlockingNotAssessed(
    checkType: ScannerCheckType,
    isNoOrNullMx: boolean,
  ): boolean {
    if (NON_BLOCKING_PARTIAL_CHECKS.has(checkType)) {
      return false;
    }
    return !(isNoOrNullMx && MX_DEPENDENT_CHECKS.has(checkType));
  }
}

// The frontend imports the shared version resolver without loading reflect-metadata.
const defineMetadata = (
  Reflect as typeof Reflect & { defineMetadata?: unknown }
).defineMetadata;
if (typeof defineMetadata === 'function') {
  Injectable()(ScoringService);
}
