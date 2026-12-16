export type PublicScanStatus = 'QUEUED' | 'RUNNING' | 'COMPLETE' | 'PARTIAL' | 'FAILED';

export interface CreatePublicScanResponse {
  scanId: string;
  domain: string;
  /** The exact name the visitor typed, when it differs from the scanned domain. */
  enteredDomain?: string;
  status: PublicScanStatus;
  accessToken: string;
  expiresAt: string;
  createdAt: string;
}

export interface PublicScanStatusResponse {
  scanId: string;
  domain: string;
  status: PublicScanStatus;
  progressPercent: number;
  completedChecks?: string[];
  totalChecksCount?: number;
  requestedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  expiresAt: string | null;
  failureReason: string | null;
}

export interface PublicScanScores {
  total: number | null;
  delivery: number | null;
  security: number | null;
  grade: string | null;
  scoreExplanation: string | null;
}

export interface PublicScanCheck {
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

export interface PublicScanFinding {
  checkType: string | null;
  severity: string;
  title: string;
  detail: string | null;
}

export interface PublicScanRecommendation {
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

export interface DomainBasicsSummary {
  nameservers: string[];
  ipv4: string[];
  ipv6: string[];
}

export interface PublicScanReportSummary {
  rulesVersion?: string;
  calculatedAt?: string;
  assessedCount?: number;
  totalChecksCount?: number;
  assessmentCoveragePercent?: number;
  notAssessedCount?: number;
  errorCount?: number;
  limitations?: string[];
  domainBasics?: DomainBasicsSummary;
}

export interface DetectedPlatformAssessment {
  platform: string;
  evidence: string[];
  authStatus: 'FULLY_SET_UP' | 'PARTLY_SET_UP' | 'NOT_AUTHENTICATED';
  missingAuth: string | null;
  setupSteps: string;
}

export interface SenderRuleChecklistItem {
  id: string;
  rule: string;
  status: 'PASS' | 'FAIL' | 'UNKNOWN' | 'PLATFORM_CHECK';
  statusLabel: string;
  detail: string;
  verifiableViaDns: boolean;
}

export interface CustomDkimSelectorResult {
  selector: string;
  fqdn: string;
  status: 'VALID' | 'INVALID_KEY' | 'REVOKED' | 'NOT_FOUND' | 'DNS_ERROR';
  validKey: boolean;
  keyType: string | null;
  keyBits: number | null;
  record: string | null;
  cnameTarget: string | null;
  detail: string;
  /** Score effect of a verified selector; null when the selector is not valid. */
  previousScore?: number | null;
  newScore?: number | null;
  scoreDelta?: number | null;
  newGrade?: string | null;
}

export interface RecheckCheckResult {
  checkType: string;
  previousStatus: string | null;
  currentStatus: string;
  outcome: 'FIXED' | 'ALREADY_OK' | 'NOT_YET' | 'REGRESSED' | 'UNKNOWN';
  previousScore: number | null;
  newScore: number | null;
  scoreDelta: number | null;
  newGrade: string | null;
  summary: string;
  observedValue: string | null;
  evidence: Record<string, unknown>;
  dnsRecords: unknown[];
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
  evidence: Record<string, unknown>;
  dnsRecords: unknown[];
  checkedAt: string;
}

export interface PublicScanReportResponse {
  scanId: string;
  domain: string;
  status: PublicScanStatus;
  scores: PublicScanScores;
  rulesVersion: string | null;
  checks: PublicScanCheck[];
  findings: PublicScanFinding[];
  recommendations: PublicScanRecommendation[];
  detectedPlatforms?: DetectedPlatformAssessment[];
  senderRules?: SenderRuleChecklistItem[];
  summary: PublicScanReportSummary | null;
  requestedAt: string;
  completedAt: string | null;
  expiresAt: string | null;
  notice: string | null;
}
