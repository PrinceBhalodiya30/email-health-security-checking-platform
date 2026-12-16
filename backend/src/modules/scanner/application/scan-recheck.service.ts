import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { DomainChecker, SCANNER_CHECKERS } from '../domain/checker.interface';
import {
  CheckerResult,
  LogicalCheckStatus,
  ScannerCheckType,
} from '../domain/scanner.types';
import { DkimChecker } from '../infrastructure/checkers/dkim.checker';
import { ScoringService } from './scoring.service';

export type RecheckPreviousCheck = {
  checkType: string;
  category: string;
  status: string;
  observedValue: string | null;
  expectedCondition: string | null;
  recommendationCode: string | null;
  errorReason: string | null;
  /**
   * Must be the FULL stored check evidence: scoring reads keys such as
   * policy, pct, partialEnforcement, nullMx, intentionalNoEmailDomain,
   * mxMismatch and policyFetched from it.
   */
  evidenceSummary: Record<string, unknown> | null;
  /** Stored check summary text; optional. */
  summary?: string | null;
};

/** Stored scan context needed to show the score effect of a DKIM selector. */
export interface DkimSelectorScoreContext {
  rulesVersion: string;
  previousScoreTotal: number | null;
  previousChecks: RecheckPreviousCheck[];
}

function cachedCheckToResult(c: RecheckPreviousCheck): CheckerResult {
  return {
    checkType: c.checkType as ScannerCheckType,
    category: c.category === 'DELIVERY' ? 'DELIVERY' : 'SECURITY',
    logicalStatus: mapDbStatusToLogical(c.status),
    severity: 'LOW',
    observedValue: c.observedValue,
    expectedCondition: c.expectedCondition ?? '',
    evidence: c.evidenceSummary ?? {},
    source: 'cached-scan-check',
    observedAt: new Date(),
    explanation: c.summary ?? '',
    recommendationCode: c.recommendationCode,
    errorReason: c.errorReason,
    checkerVersion: '1.0.0',
    dnsRecords: [],
  };
}

export interface RecheckCheckInput {
  scanId: string;
  domain: string;
  checkType: ScannerCheckType;
  rulesVersion: string;
  previousScoreTotal: number | null;
  actorUserId?: string | null;
  fixPlanStepId?: string | null;
  previousChecks: RecheckPreviousCheck[];
}

export interface RecheckCheckResult {
  checkType: string;
  previousStatus: string | null;
  currentStatus: string;
  /**
   * FIXED: failing/warning before, passes now. ALREADY_OK: it already passed in
   * the original scan and still does (nothing was fixed). NOT_YET: still not
   * passing. REGRESSED: it passed in the original scan but is now WARNING or
   * FAIL. UNKNOWN: could not be assessed.
   */
  outcome: 'FIXED' | 'ALREADY_OK' | 'NOT_YET' | 'REGRESSED' | 'UNKNOWN';
  previousScore: number | null;
  newScore: number | null;
  scoreDelta: number | null;
  newGrade: string | null;
  summary: string;
  observedValue: string | null;
  evidence: Record<string, unknown>;
  dnsRecords: CheckerResult['dnsRecords'];
  checkedAt: string;
}

export interface ScanRecheckHistoryItem {
  id: string;
  scanId: string;
  fixPlanStepId: string | null;
  checkType: string;
  resultKind: 'SINGLE_CHECK' | 'CUSTOM_DKIM_SELECTOR';
  selector: string | null;
  previousStatus: string | null;
  currentStatus: string;
  outcome: string;
  previousScore: number | null;
  newScore: number | null;
  scoreDelta: number | null;
  newGrade: string | null;
  summary: string | null;
  observedValue: string | null;
  evidence: Prisma.JsonValue;
  dnsRecords: Prisma.JsonValue;
  checkedAt: string;
}

/**
 * Every recheck re-runs live DNS/HTTP/TLS probes (crt.sh, RDAP, MX STARTTLS on
 * port 25), so one scan token or session must not be able to drive unlimited
 * probe traffic. The per-scan bucket bounds token-only (public) abuse; the
 * per-user bucket bounds a signed-in user spread across many scans.
 */
export const RECHECK_SCAN_LIMIT = 20;
export const RECHECK_SCAN_WINDOW_SECONDS = 600;
export const RECHECK_USER_LIMIT = 60;
export const RECHECK_USER_WINDOW_SECONDS = 3600;

function toInputJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function mapDbStatusToLogical(status: string): LogicalCheckStatus {
  switch (status.toUpperCase()) {
    case 'PASS':
      return 'PASS';
    case 'WARN':
    case 'WARNING':
      return 'WARNING';
    case 'FAIL':
      return 'FAIL';
    case 'ERROR':
      return 'ERROR';
    case 'INFO':
      return 'INFO';
    default:
      return 'NOT_ASSESSED';
  }
}

function mapLogicalToUiStatus(status: LogicalCheckStatus): string {
  if (status === 'WARNING') return 'WARN';
  return status;
}

@Injectable()
export class ScanRecheckService {
  constructor(
    @Inject(SCANNER_CHECKERS)
    private readonly checkers: DomainChecker[],
    private readonly dkimChecker: DkimChecker,
    private readonly scoringService: ScoringService,
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
  ) {}

  private async enforceRecheckLimits(
    scanId: string,
    actorUserId?: string | null,
  ): Promise<void> {
    const buckets: Array<[string, number, number]> = [
      [
        `recheck:scan:${scanId}`,
        RECHECK_SCAN_LIMIT,
        RECHECK_SCAN_WINDOW_SECONDS,
      ],
    ];
    if (actorUserId) {
      buckets.push([
        `recheck:user:${actorUserId}`,
        RECHECK_USER_LIMIT,
        RECHECK_USER_WINDOW_SECONDS,
      ]);
    }
    for (const [key, limit, windowSeconds] of buckets) {
      const result = await this.rateLimit.consume(key, limit, windowSeconds);
      if (!result.allowed) {
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            error: 'Too Many Requests',
            message: `Too many rechecks. Please wait ${result.retryAfterSeconds} seconds before trying again.`,
            retryAfterSeconds: result.retryAfterSeconds,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
  }

  /**
   * Verifies a custom DKIM selector. The original scan and its stored checks are
   * never modified (history stays intact); instead the effect of a verified
   * selector is recorded on the recheck row: when the selector is VALID the DKIM
   * check is re-scored as PASS on top of the stored scan, which lifts the
   * "DKIM could not be verified" score cap.
   */
  async checkCustomDkimSelector(
    scanId: string,
    domain: string,
    selector: string,
    actorUserId?: string | null,
    scoreContext?: DkimSelectorScoreContext,
  ) {
    await this.enforceRecheckLimits(scanId, actorUserId);
    const result = await this.dkimChecker.checkCustomSelector(domain, selector);
    const checkedAt = new Date();

    let previousScore: number | null = null;
    let newScore: number | null = null;
    let scoreDelta: number | null = null;
    let newGrade: string | null = null;
    let previousStatus: string | null = null;
    let currentStatus: string = result.status;
    const previousDkim = scoreContext?.previousChecks.find(
      (c) => c.checkType === 'DKIM',
    );
    if (scoreContext && previousDkim && result.validKey) {
      previousStatus = previousDkim.status;
      const dkimPass: CheckerResult = {
        ...cachedCheckToResult(previousDkim),
        logicalStatus: 'PASS',
        observedValue: result.record ?? result.fqdn,
        evidence: {
          verifiedSelector: result.selector,
          selector: result.selector,
          keyType: result.keyType,
          keyBits: result.keyBits,
          source: 'customer-supplied-selector',
        },
        source: 'custom-dkim-selector',
        explanation: result.detail,
        errorReason: null,
        recommendationCode: null,
        observedAt: checkedAt,
      };
      const base = scoreContext.previousChecks.map(cachedCheckToResult);
      const baseline = this.scoringService.calculate(
        base,
        scoreContext.rulesVersion,
      );
      const updated = this.scoringService.calculate(
        base.map((r) => (r.checkType === 'DKIM' ? dkimPass : r)),
        scoreContext.rulesVersion,
      );
      previousScore = scoreContext.previousScoreTotal;
      newScore = updated.scoreTotal;
      newGrade = updated.grade;
      scoreDelta =
        updated.scoreTotal !== null && baseline.scoreTotal !== null
          ? updated.scoreTotal - baseline.scoreTotal
          : null;
      if (previousScore !== null && scoreDelta !== null) {
        newScore = previousScore + scoreDelta;
      }
      currentStatus = 'PASS';
    }

    await this.prisma.scan_recheck_results.create({
      data: {
        scan_id: scanId,
        user_id: actorUserId ?? null,
        check_type: 'DKIM',
        result_kind: 'CUSTOM_DKIM_SELECTOR',
        selector: result.selector,
        previous_status: previousStatus,
        current_status: currentStatus,
        outcome: result.status,
        previous_score: previousScore,
        new_score: newScore,
        score_delta: scoreDelta,
        new_grade: newGrade,
        summary: result.detail,
        observed_value: result.record,
        evidence: toInputJson(result),
        dns_records: toInputJson([]),
        checked_at: checkedAt,
      },
    });
    return {
      ...result,
      previousScore,
      newScore,
      scoreDelta,
      newGrade,
      checkedAt: checkedAt.toISOString(),
    };
  }

  async getResults(scanId: string): Promise<ScanRecheckHistoryItem[]> {
    const rows = await this.prisma.scan_recheck_results.findMany({
      where: { scan_id: scanId },
      orderBy: { checked_at: 'desc' },
      take: 100,
    });
    return rows.map((row) => ({
      id: row.id,
      scanId: row.scan_id,
      fixPlanStepId: row.fix_plan_step_id,
      checkType: row.check_type,
      resultKind: row.result_kind as ScanRecheckHistoryItem['resultKind'],
      selector: row.selector,
      previousStatus: row.previous_status,
      currentStatus: row.current_status,
      outcome: row.outcome,
      previousScore: row.previous_score,
      newScore: row.new_score,
      scoreDelta: row.score_delta,
      newGrade: row.new_grade,
      summary: row.summary,
      observedValue: row.observed_value,
      evidence: row.evidence,
      dnsRecords: row.dns_records,
      checkedAt: row.checked_at.toISOString(),
    }));
  }

  isSupportedCheckType(checkType: string): checkType is ScannerCheckType {
    return this.checkers.some((checker) => checker.checkType === checkType);
  }

  async recheckSingleCheck(
    input: RecheckCheckInput,
  ): Promise<RecheckCheckResult> {
    await this.enforceRecheckLimits(input.scanId, input.actorUserId);
    const checker = this.checkers.find((c) => c.checkType === input.checkType);
    if (!checker) {
      throw new BadRequestException(
        `Unsupported check type for recheck: ${input.checkType}`,
      );
    }

    const previousCheck = input.previousChecks.find(
      (c) => c.checkType === input.checkType,
    );
    if (!previousCheck) {
      throw new BadRequestException(
        'This check was not included in the original scan and cannot be rechecked.',
      );
    }

    const freshResult = await checker.execute({
      scanId: input.scanId,
      domain: input.domain,
      rulesVersion: input.rulesVersion,
    });

    const toCachedResult = cachedCheckToResult;

    const combinedResults: CheckerResult[] = input.previousChecks.map((c) =>
      c.checkType === input.checkType ? freshResult : toCachedResult(c),
    );

    if (!combinedResults.some((r) => r.checkType === input.checkType)) {
      combinedResults.push(freshResult);
    }

    const updatedScores = this.scoringService.calculate(
      combinedResults,
      input.rulesVersion,
    );
    // Baseline: the same scan re-scored from its stored checks only. The score
    // shown after a recheck must move only because the rechecked finding moved,
    // never because rebuilding the stored checks differs slightly from the
    // original scoring pass (evidence/state drift).
    const baselineScores = this.scoringService.calculate(
      input.previousChecks.map(toCachedResult),
      input.rulesVersion,
    );
    const scoreUnchangedByRecheck =
      baselineScores.scoreTotal !== null &&
      updatedScores.scoreTotal === baselineScores.scoreTotal;

    const hasEvidence =
      Boolean(freshResult.observedValue?.trim()) ||
      Object.keys(freshResult.evidence).length > 0 ||
      freshResult.dnsRecords.length > 0;
    const previousLogical = mapDbStatusToLogical(previousCheck.status);
    let outcome: RecheckCheckResult['outcome'] = 'NOT_YET';
    if (
      freshResult.logicalStatus === 'ERROR' ||
      freshResult.logicalStatus === 'NOT_ASSESSED'
    ) {
      outcome = 'UNKNOWN';
    } else if (freshResult.logicalStatus === 'PASS') {
      if (!hasEvidence) {
        outcome = 'UNKNOWN';
      } else {
        outcome = previousLogical === 'PASS' ? 'ALREADY_OK' : 'FIXED';
      }
    } else if (previousLogical === 'PASS') {
      // WARNING / FAIL now, but it passed in the original scan.
      outcome = 'REGRESSED';
    }

    const scoreDelta =
      outcome !== 'UNKNOWN' &&
      input.previousScoreTotal !== null &&
      updatedScores.scoreTotal !== null
        ? scoreUnchangedByRecheck
          ? 0
          : updatedScores.scoreTotal -
            (baselineScores.scoreTotal ?? input.previousScoreTotal)
        : null;

    const checkedAt = new Date();
    const result: RecheckCheckResult = {
      checkType: input.checkType,
      previousStatus: previousCheck.status,
      currentStatus: mapLogicalToUiStatus(freshResult.logicalStatus),
      outcome,
      previousScore: input.previousScoreTotal,
      newScore:
        outcome === 'UNKNOWN'
          ? null
          : scoreUnchangedByRecheck && input.previousScoreTotal !== null
            ? input.previousScoreTotal
            : updatedScores.scoreTotal,
      scoreDelta,
      newGrade: outcome === 'UNKNOWN' ? null : updatedScores.grade,
      summary: freshResult.explanation,
      observedValue: freshResult.observedValue,
      evidence: freshResult.evidence,
      dnsRecords: freshResult.dnsRecords,
      checkedAt: checkedAt.toISOString(),
    };
    await this.prisma.scan_recheck_results.create({
      data: {
        scan_id: input.scanId,
        user_id: input.actorUserId ?? null,
        fix_plan_step_id: input.fixPlanStepId ?? null,
        check_type: input.checkType,
        result_kind: 'SINGLE_CHECK',
        previous_status: result.previousStatus,
        current_status: result.currentStatus,
        outcome: result.outcome,
        previous_score: result.previousScore,
        new_score: result.newScore,
        score_delta: result.scoreDelta,
        new_grade: result.newGrade,
        summary: result.summary,
        observed_value: result.observedValue,
        evidence: toInputJson(result.evidence),
        dns_records: toInputJson(result.dnsRecords),
        checked_at: checkedAt,
      },
    });
    return result;
  }
}
