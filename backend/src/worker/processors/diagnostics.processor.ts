import { Processor } from '@nestjs/bullmq';
import { InstrumentedWorkerHost } from '../../infrastructure/queue/instrumented-worker-host';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import {
  DEFAULT_JOB_TIMEOUT_MS,
  DEFAULT_WORKER_CONCURRENCY,
  DIAGNOSTICS_JOBS,
  DIAGNOSTICS_QUEUE,
} from '../../infrastructure/queue/queue.constants';
import {
  classifyJobError,
  JobErrorKind,
  PermanentJobError,
  TransientJobError,
} from '../../infrastructure/queue/queue-error.classifier';
import {
  DiagnosticsPingPayload,
  RecurringHeartbeatPayload,
} from '../../infrastructure/queue/queue.types';

type DiagnosticsJobData = DiagnosticsPingPayload | RecurringHeartbeatPayload;

@Processor(DIAGNOSTICS_QUEUE, {
  concurrency: DEFAULT_WORKER_CONCURRENCY,
})
export class DiagnosticsProcessor extends InstrumentedWorkerHost<
  Job<DiagnosticsJobData>,
  { processedAt: string }
> {
  private readonly logger = new Logger(DiagnosticsProcessor.name);

  protected async runJob(
    job: Job<DiagnosticsJobData>,
  ): Promise<{ processedAt: string }> {
    this.validatePayload(job);

    return this.withTimeout(
      this.handleJob(job),
      DEFAULT_JOB_TIMEOUT_MS,
      job.id ?? 'unknown',
    );
  }

  private async handleJob(
    job: Job<DiagnosticsJobData>,
  ): Promise<{ processedAt: string }> {
    if (job.name === DIAGNOSTICS_JOBS.PING) {
      const data = job.data as DiagnosticsPingPayload;

      if (data.permanentFailure) {
        throw new PermanentJobError(
          `Permanent failure requested for job ${job.id}`,
        );
      }

      if (data.simulateFailure) {
        throw new TransientJobError(
          `Transient failure simulated for job ${job.id} (attempt ${job.attemptsMade + 1})`,
        );
      }

      this.logger.log(
        `Processed ping job=${job.id} correlationId=${data.correlationId} idempotencyKey=${data.idempotencyKey}`,
      );

      return Promise.resolve({ processedAt: new Date().toISOString() });
    }

    if (job.name === DIAGNOSTICS_JOBS.RECURRING_HEARTBEAT) {
      this.logger.log(
        `Processed recurring heartbeat job=${job.id} correlationId=${job.data.correlationId}`,
      );
      return Promise.resolve({ processedAt: new Date().toISOString() });
    }

    throw new PermanentJobError(`Unknown job name: ${job.name}`);
  }

  private validatePayload(job: Job<DiagnosticsJobData>): void {
    const data = job.data as Partial<DiagnosticsJobData> | undefined;
    if (!data || !data.correlationId || !data.idempotencyKey) {
      throw new UnrecoverableError(
        'Invalid job payload: correlationId and idempotencyKey are required',
      );
    }
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    jobId: string,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            reject(
              new TransientJobError(
                `Job ${jobId} timed out after ${timeoutMs}ms`,
              ),
            );
          }, timeoutMs);
        }),
      ]);
    } catch (error) {
      const classified = classifyJobError(error);
      if (classified.kind === JobErrorKind.Permanent) {
        throw new UnrecoverableError(classified.message);
      }
      throw error;
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }
}
