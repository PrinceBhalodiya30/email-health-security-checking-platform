import {
  findings as PrismaFindingRow,
  scan_checks as PrismaScanCheckRow,
  scans as PrismaScanRow,
} from '@prisma/client';
import {
  PublicScanCheckView,
  PublicScanFindingView,
  PublicScanRecord,
} from '../domain/public-scan.entity';

export function mapPrismaScanToDomain(row: PrismaScanRow): PublicScanRecord {
  return {
    id: row.id,
    organisationId: row.organisation_id,
    userId: row.user_id,
    normalizedDomain: row.normalized_domain,
    status: row.status,
    scoreTotal: row.score_total,
    scoreDelivery: row.score_delivery,
    scoreSecurity: row.score_security,
    grade: row.grade,
    rulesVersion: row.rules_version,
    failureReason: row.failure_reason,
    accessTokenHash: row.access_token_hash,
    accessRevokedAt: row.access_revoked_at,
    correlationId: row.correlation_id,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function mapPrismaScanCheckToDomain(
  row: PrismaScanCheckRow,
): PublicScanCheckView {
  const details = asRecord(row.details);
  const evidence = details ? asRecord(details.evidence) : null;

  return {
    checkType: row.check_type,
    category: row.category,
    status: row.status,
    score: row.score,
    maxScore: row.max_score,
    summary: row.summary,
    observedValue: details ? asStringOrNull(details.observedValue) : null,
    expectedCondition: details
      ? asStringOrNull(details.expectedCondition)
      : null,
    recommendationCode: details
      ? asStringOrNull(details.recommendationCode)
      : null,
    errorReason: details ? asStringOrNull(details.errorReason) : null,
    includedInScore:
      details && typeof details.includedInScore === 'boolean'
        ? details.includedInScore
        : null,
    scoreReason: details ? asStringOrNull(details.scoreReason) : null,
    evidenceSummary: evidence,
  };
}

export function mapPrismaFindingToDomain(
  row: PrismaFindingRow & { scan_checks?: { check_type: string } | null },
): PublicScanFindingView {
  return {
    checkType: row.scan_checks?.check_type ?? null,
    severity: row.severity,
    title: row.title,
    detail: row.detail,
  };
}
