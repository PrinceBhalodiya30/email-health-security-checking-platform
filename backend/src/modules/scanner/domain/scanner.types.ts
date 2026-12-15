export type ScannerCheckType =
  | 'MX'
  | 'SPF'
  | 'DKIM'
  | 'DMARC'
  | 'MTA_STS'
  | 'TLS_RPT'
  | 'DNSSEC'
  | 'CAA'
  | 'BLOCKLISTS'
  | 'LOOKALIKE_DOMAINS'
  | 'FORGOTTEN_SERVICES'
  | 'DOMAIN_EXPIRY'
  | 'TLS_CERTIFICATE'
  | 'BIMI';

/**
 * Checks that are shown in reports but never scored, counted in coverage, or
 * turned into findings, fix steps or monitoring alerts.
 */
export const INFORMATIONAL_CHECK_TYPES: ReadonlySet<ScannerCheckType> =
  new Set<ScannerCheckType>(['BIMI']);

export type ScannerCheckCategory = 'DELIVERY' | 'SECURITY';

export type LogicalCheckStatus =
  'PASS' | 'WARNING' | 'FAIL' | 'NOT_ASSESSED' | 'ERROR' | 'INFO';

export type DbCheckStatus =
  'PASS' | 'WARN' | 'FAIL' | 'INFO' | 'SKIPPED' | 'ERROR';

export type FindingSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type ScanGrade = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export interface ObservedDnsRecord {
  queryName: string;
  recordType: string;
  rcode: string;
  answers: unknown[];
  ttl?: number;
  dnssecValidated?: boolean;
  queriedAt: Date;
}

export interface CheckerContext {
  scanId: string;
  domain: string;
  rulesVersion: string;
}

export interface CheckerResult {
  checkType: ScannerCheckType;
  category: ScannerCheckCategory;
  logicalStatus: LogicalCheckStatus;
  severity: FindingSeverity;
  observedValue: string | null;
  expectedCondition: string;
  evidence: Record<string, unknown>;
  source: string;
  observedAt: Date;
  explanation: string;
  recommendationCode: string | null;
  errorReason: string | null;
  checkerVersion: string;
  dnsRecords: ObservedDnsRecord[];
}

export interface GeneratedFinding {
  checkType: ScannerCheckType;
  severity: FindingSeverity;
  title: string;
  detail: string;
  evidence: Record<string, unknown>;
}

export interface CheckScoreEntry {
  checkType: ScannerCheckType;
  category: ScannerCheckCategory;
  dbStatus: DbCheckStatus;
  score: number | null;
  maxScore: number;
  includedInScore: boolean;
  scoreReason?: string | null;
}

export interface NormalizedScoreReport {
  rulesVersion: string;
  calculatedAt: Date;
  scoreTotal: number | null;
  scoreDelivery: number | null;
  scoreSecurity: number | null;
  grade: ScanGrade | null;
  finalScanStatus: 'COMPLETE' | 'PARTIAL' | 'FAILED';
  assessedCount: number;
  totalChecksCount: number;
  assessmentCoveragePercent: number;
  notAssessedCount: number;
  errorCount: number;
  limitations: string[];
  perCheckScores: CheckScoreEntry[];
}

export function mapLogicalStatusToDb(
  status: LogicalCheckStatus,
): DbCheckStatus {
  switch (status) {
    case 'PASS':
      return 'PASS';
    case 'WARNING':
      return 'WARN';
    case 'FAIL':
      return 'FAIL';
    case 'NOT_ASSESSED':
      return 'SKIPPED';
    case 'ERROR':
      return 'ERROR';
    case 'INFO':
      return 'INFO';
  }
}
