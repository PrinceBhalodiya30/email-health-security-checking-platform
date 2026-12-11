import {
  PublicScanCheckView,
  PublicScanFindingView,
  PublicScanRecord,
  PublicScanStatus,
} from './public-scan.entity';

export const PUBLIC_SCAN_REPOSITORY = Symbol('PUBLIC_SCAN_REPOSITORY');

export interface QueuedScanSummary {
  id: string;
  normalizedDomain: string;
  correlationId: string | null;
  createdAt: Date;
}

export interface CreateAnonymousScanInput {
  normalizedDomain: string;
  requesterIpHash: string;
  accessTokenHash: string;
  correlationId: string;
  expiresAt: Date;
}

export interface PublicScanWithReportData {
  scan: PublicScanRecord;
  checks: PublicScanCheckView[];
  findings: PublicScanFindingView[];
  summary: Record<string, unknown> | null;
}

export interface PublicScanRepositoryPort {
  createAnonymousScan(
    input: CreateAnonymousScanInput,
  ): Promise<PublicScanRecord>;
  findById(scanId: string): Promise<PublicScanRecord | null>;
  findWithReportById(scanId: string): Promise<PublicScanWithReportData | null>;
  countActiveAnonymousScansByIpHash(ipHash: string): Promise<number>;
  markFailed(scanId: string, failureReason: string): Promise<void>;
  markRunning(
    scanId: string,
    allowResumeRunning?: boolean,
  ): Promise<Date | null>;
  markPartialOrchestrationComplete(
    scanId: string,
    rulesVersion: string,
    reason: string,
    expectedStartedAt: Date,
  ): Promise<boolean>;
  recoverStaleScans(staleMinutes: number, batchSize: number): Promise<number>;
  findQueuedScansOlderThan(
    minutes: number,
    batchSize: number,
  ): Promise<QueuedScanSummary[]>;
  revokeAccessToken?(scanId: string): Promise<void>;
  updateStatus?(scanId: string, status: PublicScanStatus): Promise<void>;
  deleteExpiredAnonymousScans(batchSize: number): Promise<number>;
}
