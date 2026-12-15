export interface BaseJobPayload {
  correlationId: string;
  idempotencyKey: string;
  requestedAt: string;
}

export interface DiagnosticsPingPayload extends BaseJobPayload {
  message: string;
  simulateFailure?: boolean;
  permanentFailure?: boolean;
}

export interface RecurringHeartbeatPayload extends BaseJobPayload {
  source: 'worker-scheduler';
}

export interface RunPublicScanPayload extends BaseJobPayload {
  scanId: string;
  normalizedDomain: string;
}

export interface CleanupExpiredScansPayload extends BaseJobPayload {
  batchSize: number;
}

export interface MonitoringScanTickPayload extends BaseJobPayload {
  batchSize: number;
}

export interface VerificationRecheckPayload extends BaseJobPayload {
  batchSize: number;
}

export type HostedDnsMaintenancePayload = BaseJobPayload;

export interface LookalikeWeeklyDomainPayload extends BaseJobPayload {
  domainId: string;
}

export interface RecoverStaleRunsPayload extends BaseJobPayload {
  maxAgeMinutes: number;
}

export interface RunMonitoringDomainPayload extends BaseJobPayload {
  monitoringDomainId: string;
  domainId: string;
  userId: string;
  domain: string;
}

export interface SendAlertEmailPayload extends BaseJobPayload {
  notificationLogId: string;
  alertId: string;
  userId: string;
  email: string;
  subject: string;
  textBody: string;
}

export interface SendAlertWebhookPayload extends BaseJobPayload {
  notificationLogId: string;
  channel: 'SLACK' | 'TEAMS';
  encryptedUrl: string;
  text: string;
}

export interface SendWeeklySummaryPayload extends BaseJobPayload {
  batchSize: number;
}

export interface ProcessDmarcReportPayload extends BaseJobPayload {
  importId: string;
  domainId: string;
  userId: string;
}

/**
 * Re-parses the stored raw reports of one domain with the current parser and
 * sender-identification rules. Only imports processed before `requestedBefore`
 * are touched, so a run is resumable and chained batches always terminate.
 */
export interface ReprocessDmarcDomainPayload extends BaseJobPayload {
  domainId: string;
  requestedBefore: string;
  batchNumber: number;
}

export interface PurgeExpiredDmarcReportsPayload extends BaseJobPayload {
  batchSize: number;
}

export interface RecoverStuckDmarcImportsPayload extends BaseJobPayload {
  batchSize: number;
  /** Imports younger than this are left alone. */
  minAgeMinutes: number;
  /** Imports older than this are marked FAILED instead of re-enqueued. */
  maxAgeHours: number;
}

export interface CloudflareVerifyChangePayload extends BaseJobPayload {
  changeId: string;
  workspaceId: string;
  domainId: string;
}

export interface RetentionPurgePayload extends BaseJobPayload {
  batchSize: number;
}

export interface SendWorkspaceInvitationPayload extends BaseJobPayload {
  invitationId: string;
  workspaceId: string;
  email: string;
  role: 'ADMIN' | 'MEMBER' | 'VIEWER';
  inviteUrl: string;
}
