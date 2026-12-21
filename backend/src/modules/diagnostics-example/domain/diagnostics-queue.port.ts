import { DiagnosticsPingRequest } from './diagnostics-job.entity';

export const DIAGNOSTICS_QUEUE_PORT = Symbol('DIAGNOSTICS_QUEUE_PORT');

export interface EnqueuedJobReceipt {
  jobId: string;
  queueName: string;
  correlationId: string;
  idempotencyKey: string;
}

export type DiagnosticsPingJobState =
  | 'waiting'
  | 'waiting-children'
  | 'prioritized'
  | 'active'
  | 'delayed'
  | 'completed'
  | 'failed'
  | 'unknown';

export interface DiagnosticsPingJobStatus {
  jobId: string;
  queueName: string;
  state: DiagnosticsPingJobState;
  attemptsMade: number;
  queuedAt: string;
  processedAt: string | null;
  finishedAt: string | null;
  failedReason: string | null;
}

export interface DiagnosticsQueuePort {
  enqueuePing(request: DiagnosticsPingRequest): Promise<EnqueuedJobReceipt>;
  getPingStatus(jobId: string): Promise<DiagnosticsPingJobStatus | null>;
}
