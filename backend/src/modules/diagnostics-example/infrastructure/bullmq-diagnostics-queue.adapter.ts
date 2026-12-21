import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  DIAGNOSTICS_JOBS,
  DIAGNOSTICS_QUEUE,
} from '../../../infrastructure/queue/queue.constants';
import { DiagnosticsPingPayload } from '../../../infrastructure/queue/queue.types';
import { DiagnosticsPingRequest } from '../domain/diagnostics-job.entity';
import {
  DiagnosticsPingJobState,
  DiagnosticsPingJobStatus,
  DiagnosticsQueuePort,
  EnqueuedJobReceipt,
} from '../domain/diagnostics-queue.port';

@Injectable()
export class BullmqDiagnosticsQueueAdapter implements DiagnosticsQueuePort {
  constructor(
    @InjectQueue(DIAGNOSTICS_QUEUE)
    private readonly diagnosticsQueue: Queue<DiagnosticsPingPayload>,
  ) {}

  async enqueuePing(
    request: DiagnosticsPingRequest,
  ): Promise<EnqueuedJobReceipt> {
    const payload: DiagnosticsPingPayload = {
      message: request.message,
      correlationId: request.correlationId,
      idempotencyKey: request.idempotencyKey,
      requestedAt: request.requestedAt,
      simulateFailure: request.simulateFailure,
      permanentFailure: request.permanentFailure,
    };

    const job = await this.diagnosticsQueue.add(
      DIAGNOSTICS_JOBS.PING,
      payload,
      {
        // BullMQ deduplicates active/waiting jobs sharing the same jobId
        jobId: request.idempotencyKey,
      },
    );

    return {
      jobId: job.id ?? request.idempotencyKey,
      queueName: DIAGNOSTICS_QUEUE,
      correlationId: request.correlationId,
      idempotencyKey: request.idempotencyKey,
    };
  }

  async getPingStatus(jobId: string): Promise<DiagnosticsPingJobStatus | null> {
    const job = await this.diagnosticsQueue.getJob(jobId);
    if (job?.name !== DIAGNOSTICS_JOBS.PING) {
      return null;
    }

    const rawState = await job.getState();
    const state: DiagnosticsPingJobState =
      rawState === 'waiting' ||
      rawState === 'waiting-children' ||
      rawState === 'prioritized' ||
      rawState === 'active' ||
      rawState === 'delayed' ||
      rawState === 'completed' ||
      rawState === 'failed'
        ? rawState
        : 'unknown';

    return {
      jobId: job.id ?? jobId,
      queueName: DIAGNOSTICS_QUEUE,
      state,
      attemptsMade: job.attemptsMade,
      queuedAt: new Date(job.timestamp).toISOString(),
      processedAt: job.processedOn
        ? new Date(job.processedOn).toISOString()
        : null,
      finishedAt: job.finishedOn
        ? new Date(job.finishedOn).toISOString()
        : null,
      failedReason: job.failedReason ?? null,
    };
  }
}
