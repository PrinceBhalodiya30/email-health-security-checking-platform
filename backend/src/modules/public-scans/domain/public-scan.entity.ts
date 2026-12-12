import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { ScanAccessDeniedError } from './public-scan.errors';
import {
  DetectedPlatformAssessment,
  SenderRuleChecklistItem,
} from '../../scanner/application/sender-compliance.service';

export type PublicScanStatus =
  'QUEUED' | 'RUNNING' | 'COMPLETE' | 'PARTIAL' | 'FAILED';

export interface PublicScanRecord {
  id: string;
  userId: string | null;
  normalizedDomain: string;
  status: PublicScanStatus;
  scoreTotal: number | null;
  scoreDelivery: number | null;
  scoreSecurity: number | null;
  grade: string | null;
  rulesVersion: string | null;
  failureReason: string | null;
  accessTokenHash: string | null;
  accessRevokedAt: Date | null;
  correlationId: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  expiresAt: Date | null;
}

export interface PublicScanCheckView {
  checkType: string;
  category: string;
  status: string;
  score: number | null;
  maxScore: number | null;
  summary: string | null;
  observedValue: string | null;
  expectedCondition: string | null;
  recommendationCode: string | null;
  errorReason: string | null;
  includedInScore?: boolean | null;
  scoreReason?: string | null;
  evidenceSummary: Record<string, unknown> | null;
}

export interface PublicScanFindingView {
  checkType: string | null;
  severity: string;
  title: string;
  detail: string | null;
}

export interface PublicScanRecommendationView {
  title: string;
  affectedCheck: string;
  reason: string;
  observedEvidence: string | null;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  suggestedAction: string;
  expectedBenefit: string;
  limitationsOrPrerequisites: string;
  assessmentRequired: boolean;
}

export interface PublicScanScoresView {
  total: number | null;
  delivery: number | null;
  security: number | null;
  grade: string | null;
  scoreExplanation: string | null;
}

export const TOTAL_DIAGNOSTIC_CHECKS = 13;

export interface PublicScanStatusView {
  scanId: string;
  domain: string;
  status: PublicScanStatus;
  progressPercent: number;
  completedChecks: string[];
  totalChecksCount: number;
  requestedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  expiresAt: string | null;
  failureReason: string | null;
}

export interface PublicScanReportView {
  scanId: string;
  domain: string;
  status: PublicScanStatus;
  scores: PublicScanScoresView;
  rulesVersion: string | null;
  checks: PublicScanCheckView[];
  findings: PublicScanFindingView[];
  recommendations: PublicScanRecommendationView[];
  detectedPlatforms?: DetectedPlatformAssessment[];
  senderRules?: SenderRuleChecklistItem[];
  summary: Record<string, unknown> | null;
  requestedAt: string;
  completedAt: string | null;
  expiresAt: string | null;
  notice: string | null;
}

export function generateCapabilityToken(): {
  rawToken: string;
  tokenHash: string;
} {
  const rawToken = randomBytes(32).toString('hex');
  return {
    rawToken,
    tokenHash: hashCapabilityToken(rawToken),
  };
}

export function hashCapabilityToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function hashClientIp(ip: string, secret: string): string {
  return createHmac('sha256', secret).update(ip, 'utf8').digest('hex');
}

export function assertValidPublicScanAccess(
  scan: PublicScanRecord | null,
  rawToken: string | undefined,
  now: Date = new Date(),
): PublicScanRecord {
  if (!scan || !rawToken || rawToken.trim().length === 0) {
    throw new ScanAccessDeniedError();
  }

  if (!scan.accessTokenHash) {
    throw new ScanAccessDeniedError();
  }

  if (scan.accessRevokedAt !== null) {
    throw new ScanAccessDeniedError();
  }

  if (scan.expiresAt !== null && scan.expiresAt.getTime() <= now.getTime()) {
    throw new ScanAccessDeniedError();
  }

  const providedHash = hashCapabilityToken(rawToken.trim());
  const expectedBuf = Buffer.from(scan.accessTokenHash, 'hex');
  const providedBuf = Buffer.from(providedHash, 'hex');

  if (
    expectedBuf.length !== providedBuf.length ||
    !timingSafeEqual(expectedBuf, providedBuf)
  ) {
    throw new ScanAccessDeniedError();
  }

  return scan;
}

export function computeScanProgressPercent(
  status: PublicScanStatus,
  completedCount = 0,
  totalChecksCount = TOTAL_DIAGNOSTIC_CHECKS,
): number {
  switch (status) {
    case 'QUEUED':
      return 0;
    case 'RUNNING':
      if (completedCount <= 0 || totalChecksCount <= 0) {
        return 5;
      }
      return Math.min(
        95,
        Math.round((completedCount / totalChecksCount) * 100),
      );
    case 'COMPLETE':
    case 'PARTIAL':
    case 'FAILED':
      return 100;
  }
}
