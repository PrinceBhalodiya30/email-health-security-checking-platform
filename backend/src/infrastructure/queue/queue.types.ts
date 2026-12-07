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

export interface RecoverStaleRunsPayload extends BaseJobPayload {
  maxAgeMinutes: number;
}

export interface RunMonitoringDomainPayload extends BaseJobPayload {
  monitoringDomainId: string;
  domainId: string;
  organisationId: string;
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
