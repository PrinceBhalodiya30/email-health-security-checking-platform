import { OnWorkerEvent, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import { runWithJobContext, sanitizeCorrelationId } from './job-context';

/**
 * Base class for BullMQ processors.
 *
 * - `process()` runs the subclass's `runJob()` inside the job context, so
 *   logs and audit rows carry the job's correlation id.
 * - Failed / completed worker events are logged once, here, with structured
 *   fields and never the payload (payloads can contain emails and tokens).
 *
 * Subclasses implement `runJob()` instead of `process()`.
 */
export abstract class InstrumentedWorkerHost<
  J extends Job = Job,
  R = unknown,
> extends WorkerHost {
  private readonly eventLog = new Logger(this.constructor.name);

  protected abstract runJob(job: J, token?: string): Promise<R>;

  process(job: J, token?: string): Promise<R> {
    return runWithJobContext(job, () => this.runJob(job, token));
  }

  @OnWorkerEvent('completed')
  logJobCompleted(job: Job): void {
    const correlationId = jobCorrelationId(job);
    const fields = {
      message: 'Job completed',
      event: 'job_completed',
      queue: job.queueName,
      jobName: job.name,
      jobId: job.id,
      correlationId,
      attempt: job.attemptsMade + 1,
      durationMs:
        job.finishedOn && job.processedOn
          ? job.finishedOn - job.processedOn
          : undefined,
    };
    // Scheduler ticks run constantly; keep them out of info-level output.
    if (correlationId?.startsWith('scheduled-')) {
      this.eventLog.debug(fields);
    } else {
      this.eventLog.log(fields);
    }
  }

  @OnWorkerEvent('failed')
  logJobFailed(job: Job | undefined, error: Error): void {
    const maxAttempts = job?.opts?.attempts ?? 1;
    const attemptsMade = job?.attemptsMade ?? 0;
    const terminal =
      error instanceof UnrecoverableError || attemptsMade >= maxAttempts;
    const fields = {
      message: terminal ? 'Job failed permanently' : 'Job failed; will retry',
      event: terminal ? 'job_failed' : 'job_retry_scheduled',
      queue: job?.queueName,
      jobName: job?.name,
      jobId: job?.id,
      correlationId: jobCorrelationId(job),
      attempt: attemptsMade,
      maxAttempts,
      willRetry: !terminal,
      err: error,
    };
    if (terminal) {
      this.eventLog.error(fields);
    } else {
      this.eventLog.warn(fields);
    }
  }
}

function jobCorrelationId(job: Job | undefined): string | undefined {
  const data = job?.data as { correlationId?: unknown } | undefined;
  return sanitizeCorrelationId(data?.correlationId);
}
