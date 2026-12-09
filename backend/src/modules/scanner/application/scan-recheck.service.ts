import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { DomainChecker, SCANNER_CHECKERS } from '../domain/checker.interface';
import {
  CheckerResult,
  LogicalCheckStatus,
  ScannerCheckType,
} from '../domain/scanner.types';
import { DkimChecker } from '../infrastructure/checkers/dkim.checker';
import { ScoringService } from './scoring.service';

export interface RecheckCheckInput {
  scanId: string;
  domain: string;
  checkType: ScannerCheckType;
  rulesVersion: string;
  previousScoreTotal: number | null;
  previousChecks: Array<{
    checkType: string;
    category: string;
    status: string;
    observedValue: string | null;
    expectedCondition: string | null;
    recommendationCode: string | null;
    errorReason: string | null;
    evidenceSummary: Record<string, unknown> | null;
  }>;
}

export interface RecheckCheckResult {
  checkType: ScannerCheckType;
  previousStatus: string | null;
  currentStatus: string;
  outcome: 'FIXED' | 'NOT_YET' | 'UNKNOWN';
  previousScore: number | null;
  newScore: number | null;
  scoreDelta: number | null;
  newGrade: string | null;
  summary: string;
  observedValue: string | null;
  checkedAt: string;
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
  ) {}

  async checkCustomDkimSelector(domain: string, selector: string) {
    return this.dkimChecker.checkCustomSelector(domain, selector);
  }

  async recheckSingleCheck(
    input: RecheckCheckInput,
  ): Promise<RecheckCheckResult> {
    const checker = this.checkers.find((c) => c.checkType === input.checkType);
    if (!checker) {
      throw new BadRequestException(
        `Unsupported check type for recheck: ${input.checkType}`,
      );
    }

    const previousCheck = input.previousChecks.find(
      (c) => c.checkType === input.checkType,
    );

    const freshResult = await checker.execute({
      scanId: input.scanId,
      domain: input.domain,
      rulesVersion: input.rulesVersion,
    });

    const combinedResults: CheckerResult[] = input.previousChecks.map((c) => {
      if (c.checkType === input.checkType) {
        return freshResult;
      }
      return {
        checkType: c.checkType as ScannerCheckType,
        category: (c.category === 'DELIVERY' ? 'DELIVERY' : 'SECURITY') as
          | 'DELIVERY'
          | 'SECURITY',
        logicalStatus: mapDbStatusToLogical(c.status),
        severity: 'LOW',
        observedValue: c.observedValue,
        expectedCondition: c.expectedCondition ?? '',
        evidence: c.evidenceSummary ?? {},
        source: 'cached-scan-check',
        observedAt: new Date(),
        explanation: '',
        recommendationCode: c.recommendationCode,
        errorReason: c.errorReason,
        checkerVersion: '1.0.0',
        dnsRecords: [],
      };
    });

    if (
      !combinedResults.some((r) => r.checkType === input.checkType)
    ) {
      combinedResults.push(freshResult);
    }

    const updatedScores = this.scoringService.calculate(
      combinedResults,
      input.rulesVersion,
    );

    let outcome: 'FIXED' | 'NOT_YET' | 'UNKNOWN' = 'NOT_YET';
    if (
      freshResult.logicalStatus === 'ERROR' ||
      freshResult.logicalStatus === 'NOT_ASSESSED'
    ) {
      outcome = 'UNKNOWN';
    } else if (freshResult.logicalStatus === 'PASS') {
      outcome = 'FIXED';
    }

    const scoreDelta =
      input.previousScoreTotal !== null && updatedScores.scoreTotal !== null
        ? updatedScores.scoreTotal - input.previousScoreTotal
        : null;

    return {
      checkType: input.checkType,
      previousStatus: previousCheck?.status ?? null,
      currentStatus: mapLogicalToUiStatus(freshResult.logicalStatus),
      outcome,
      previousScore: input.previousScoreTotal,
      newScore: updatedScores.scoreTotal,
      scoreDelta,
      newGrade: updatedScores.grade,
      summary: freshResult.explanation,
      observedValue: freshResult.observedValue,
      checkedAt: new Date().toISOString(),
    };
  }
}
