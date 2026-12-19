import { Processor } from '@nestjs/bullmq';
import { InstrumentedWorkerHost } from '../../infrastructure/queue/instrumented-worker-host';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import {
  DEFAULT_WORKER_CONCURRENCY,
  DONE_FOR_YOU_EMAIL_TIMEOUT_MS,
  DONE_FOR_YOU_FOLLOW_UP_TIMEOUT_MS,
  DONE_FOR_YOU_JOBS,
  DONE_FOR_YOU_QUEUE,
  DONE_FOR_YOU_SWEEP_TIMEOUT_MS,
} from '../../infrastructure/queue/queue.constants';
import type {
  DoneForYouSweepPayload,
  RunDoneForYouFollowUpPayload,
  SendDoneForYouEmailPayload,
} from '../../infrastructure/queue/queue.types';
import { DoneForYouBackgroundService } from '../../modules/done-for-you/application/done-for-you-background.service';

type Data =
  | SendDoneForYouEmailPayload
  | RunDoneForYouFollowUpPayload
  | DoneForYouSweepPayload;

@Processor(DONE_FOR_YOU_QUEUE, { concurrency: DEFAULT_WORKER_CONCURRENCY })
export class DoneForYouProcessor extends InstrumentedWorkerHost<
  Job<Data>,
  { outcome: string }
> {
  private readonly logger = new Logger(DoneForYouProcessor.name);

  constructor(private readonly background: DoneForYouBackgroundService) {
    super();
  }

  protected async runJob(job: Job<Data>): Promise<{ outcome: string }> {
    const data = job.data as Partial<Data> | undefined;
    if (!data?.correlationId || !data.idempotencyKey) {
      throw new UnrecoverableError(
        'Invalid Done for You job payload: correlationId and idempotencyKey are required',
      );
    }
    if (job.name === DONE_FOR_YOU_JOBS.SEND_STATUS_EMAIL) {
      const p = job.data as SendDoneForYouEmailPayload;
      if (!p.orderId || !p.kind || !p.eventKey) {
        throw new UnrecoverableError('Invalid Done for You email payload');
      }
      try {
        const res = await this.withTimeout(
          this.background.sendStatusEmail(p),
          DONE_FOR_YOU_EMAIL_TIMEOUT_MS,
          job.id ?? 'unknown',
        );
        this.logger.log(
          `Done for You email kind=${p.kind} order=${p.orderId} outcome=${res.outcome} correlationId=${p.correlationId}`,
        );
        return res;
      } catch (error) {
        const maxAttempts = job.opts?.attempts ?? 1;
        if (job.attemptsMade + 1 >= maxAttempts) {
          // Out of attempts: hand over to the hourly sweep instead of dropping the email.
          await this.background
            .markEmailFailed(p.orderId, p.kind, p.eventKey)
            .catch((e: unknown) =>
              this.logger.error(
                `Could not record email retry marker order=${p.orderId}: ${e instanceof Error ? e.message : 'unknown'}`,
              ),
            );
        }
        throw error;
      }
    }
    if (job.name === DONE_FOR_YOU_JOBS.RUN_FOLLOW_UP_SCAN) {
      const p = job.data as RunDoneForYouFollowUpPayload;
      if (!p.jobId)
        throw new UnrecoverableError('Invalid Done for You follow-up payload');
      try {
        const res = await this.withTimeout(
          this.background.runFollowUp(p),
          DONE_FOR_YOU_FOLLOW_UP_TIMEOUT_MS,
          job.id ?? 'unknown',
        );
        this.logger.log(
          `Done for You follow-up job=${p.jobId} outcome=${res.outcome} correlationId=${p.correlationId}`,
        );
        return res;
      } catch (error) {
        const maxAttempts = job.opts?.attempts ?? 1;
        if (
          error instanceof UnrecoverableError ||
          job.attemptsMade + 1 >= maxAttempts
        ) {
          await this.background
            .markFollowUpFailed(
              p.jobId,
              error instanceof Error ? error.message : 'unknown error',
            )
            .catch((e: unknown) =>
              this.logger.error(
                `Could not record follow-up failure job=${p.jobId}: ${e instanceof Error ? e.message : 'unknown'}`,
              ),
            );
        }
        throw error;
      }
    }
    if (job.name === DONE_FOR_YOU_JOBS.SWEEP) {
      const p = job.data as DoneForYouSweepPayload;
      const res = await this.withTimeout(
        this.background.runSweep({
          ...p,
          batchSize:
            Number.isInteger(p.batchSize) && p.batchSize > 0
              ? p.batchSize
              : 100,
        }),
        DONE_FOR_YOU_SWEEP_TIMEOUT_MS,
        job.id ?? 'unknown',
      );
      this.logger.log(
        `Done for You sweep ${JSON.stringify(res)} correlationId=${p.correlationId}`,
      );
      return res;
    }
    throw new UnrecoverableError(`Unknown Done for You job ${job.name}`);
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
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `Done for You job ${jobId} timed out after ${timeoutMs}ms`,
                ),
              ),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
