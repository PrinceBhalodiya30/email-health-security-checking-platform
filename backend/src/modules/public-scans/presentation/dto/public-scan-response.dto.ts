import {
  INFORMATIONAL_CHECK_TYPES,
  ScannerCheckType,
} from '../../../scanner/domain/scanner.types';
import { Expose, plainToInstance, Type } from 'class-transformer';
import {
  DetectedPlatformAssessment,
  SenderComplianceService,
  SenderRuleChecklistItem,
} from '../../../scanner/application/sender-compliance.service';
import {
  computeScanProgressPercent,
  PublicScanCheckView,
  PublicScanFindingView,
  PublicScanRecommendationView,
  PublicScanRecord,
  PublicScanReportView,
  PublicScanScoresView,
  PublicScanStatus,
  PublicScanStatusView,
  TOTAL_DIAGNOSTIC_CHECKS,
} from '../../domain/public-scan.entity';

export class PublicScanScoresResponseDto implements PublicScanScoresView {
  @Expose()
  total!: number | null;

  @Expose()
  delivery!: number | null;

  @Expose()
  security!: number | null;

  @Expose()
  grade!: string | null;

  @Expose()
  scoreExplanation!: string | null;
}

export class PublicScanCheckResponseDto implements PublicScanCheckView {
  @Expose()
  checkType!: string;

  @Expose()
  category!: string;

  @Expose()
  status!: string;

  @Expose()
  score!: number | null;

  @Expose()
  maxScore!: number | null;

  @Expose()
  summary!: string | null;

  @Expose()
  observedValue!: string | null;

  @Expose()
  expectedCondition!: string | null;

  @Expose()
  recommendationCode!: string | null;

  @Expose()
  errorReason!: string | null;

  @Expose()
  includedInScore?: boolean | null;

  @Expose()
  scoreReason?: string | null;

  @Expose()
  evidenceSummary!: Record<string, unknown> | null;
}

export class PublicScanFindingResponseDto implements PublicScanFindingView {
  @Expose()
  checkType!: string | null;

  @Expose()
  severity!: string;

  @Expose()
  title!: string;

  @Expose()
  detail!: string | null;
}

export class PublicScanRecommendationResponseDto implements PublicScanRecommendationView {
  @Expose()
  title!: string;

  @Expose()
  affectedCheck!: string;

  @Expose()
  reason!: string;

  @Expose()
  observedEvidence!: string | null;

  @Expose()
  severity!: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

  @Expose()
  suggestedAction!: string;

  @Expose()
  expectedBenefit!: string;

  @Expose()
  limitationsOrPrerequisites!: string;

  @Expose()
  assessmentRequired!: boolean;
}

export class PublicScanStatusResponseDto implements PublicScanStatusView {
  @Expose()
  scanId!: string;

  @Expose()
  domain!: string;

  @Expose()
  status!: PublicScanStatus;

  @Expose()
  progressPercent!: number;

  @Expose()
  completedChecks!: string[];

  @Expose()
  totalChecksCount!: number;

  @Expose()
  requestedAt!: string;

  @Expose()
  startedAt!: string | null;

  @Expose()
  completedAt!: string | null;

  @Expose()
  expiresAt!: string | null;

  @Expose()
  failureReason!: string | null;

  static fromDomain(
    scan: PublicScanRecord,
    allCompletedChecks: string[] = [],
  ): PublicScanStatusResponseDto {
    // Informational checks (BIMI) are not part of the 13 scored checks, so keep
    // them out of the progress count to avoid "14 of 13".
    const completedChecks = allCompletedChecks.filter(
      (c) => !INFORMATIONAL_CHECK_TYPES.has(c as ScannerCheckType),
    );
    return plainToInstance(
      PublicScanStatusResponseDto,
      {
        scanId: scan.id,
        domain: scan.normalizedDomain,
        status: scan.status,
        progressPercent: computeScanProgressPercent(
          scan.status,
          completedChecks.length,
          TOTAL_DIAGNOSTIC_CHECKS,
        ),
        completedChecks,
        totalChecksCount: TOTAL_DIAGNOSTIC_CHECKS,
        requestedAt: scan.createdAt.toISOString(),
        startedAt: scan.startedAt ? scan.startedAt.toISOString() : null,
        completedAt: scan.completedAt ? scan.completedAt.toISOString() : null,
        expiresAt: scan.expiresAt ? scan.expiresAt.toISOString() : null,
        failureReason: scan.failureReason,
      },
      { excludeExtraneousValues: true },
    );
  }
}

export class PublicScanReportResponseDto implements PublicScanReportView {
  @Expose()
  scanId!: string;

  @Expose()
  domain!: string;

  @Expose()
  status!: PublicScanStatus;

  @Expose()
  @Type(() => PublicScanScoresResponseDto)
  scores!: PublicScanScoresResponseDto;

  @Expose()
  rulesVersion!: string | null;

  @Expose()
  @Type(() => PublicScanCheckResponseDto)
  checks!: PublicScanCheckResponseDto[];

  @Expose()
  @Type(() => PublicScanFindingResponseDto)
  findings!: PublicScanFindingResponseDto[];

  @Expose()
  @Type(() => PublicScanRecommendationResponseDto)
  recommendations!: PublicScanRecommendationResponseDto[];

  @Expose()
  detectedPlatforms?: DetectedPlatformAssessment[];

  @Expose()
  senderRules?: SenderRuleChecklistItem[];

  @Expose()
  summary!: Record<string, unknown> | null;

  @Expose()
  requestedAt!: string;

  @Expose()
  completedAt!: string | null;

  @Expose()
  expiresAt!: string | null;

  @Expose()
  notice!: string | null;

  static fromDomain(
    scan: PublicScanRecord,
    checks: PublicScanCheckView[],
    findings: PublicScanFindingView[],
    recommendations: PublicScanRecommendationView[],
    summary: Record<string, unknown> | null,
  ): PublicScanReportResponseDto {
    let scoreExplanation: string | null = null;
    if (scan.scoreTotal === null) {
      scoreExplanation =
        scan.status === 'FAILED'
          ? 'Overall score could not be calculated because the scan failed before completing DNS checks.'
          : 'Overall score could not be calculated due to insufficient core DNS check evidence (MX, SPF, DMARC).';
    } else if (summary && Array.isArray(summary.limitations)) {
      const capReason = summary.limitations.find(
        (item): item is string =>
          typeof item === 'string' && item.startsWith('Score capped at '),
      );
      if (capReason) {
        scoreExplanation = capReason;
      }
    }

    const senderCompliance = new SenderComplianceService();
    const complianceInput = checks.map((c) => ({
      checkType: c.checkType,
      status: c.status,
      observedValue: c.observedValue,
      evidenceSummary: c.evidenceSummary,
    }));
    const detectedPlatforms =
      senderCompliance.detectSendingPlatforms(complianceInput);
    const senderRules =
      senderCompliance.evaluateBulkSenderRules(complianceInput);

    return plainToInstance(
      PublicScanReportResponseDto,
      {
        scanId: scan.id,
        domain: scan.normalizedDomain,
        status: scan.status,
        scores: {
          total: scan.scoreTotal,
          delivery: scan.scoreDelivery,
          security: scan.scoreSecurity,
          grade: scan.grade,
          scoreExplanation,
        },
        rulesVersion: scan.rulesVersion,
        checks,
        findings,
        recommendations,
        detectedPlatforms,
        senderRules,
        summary,
        requestedAt: scan.createdAt.toISOString(),
        completedAt: scan.completedAt ? scan.completedAt.toISOString() : null,
        expiresAt: scan.expiresAt ? scan.expiresAt.toISOString() : null,
        notice: scan.failureReason,
      },
      { excludeExtraneousValues: true },
    );
  }
}
