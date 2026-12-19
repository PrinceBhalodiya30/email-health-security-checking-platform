import { Processor } from '@nestjs/bullmq';
import { InstrumentedWorkerHost } from '../../infrastructure/queue/instrumented-worker-host';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import {
  RETENTION_JOB_TIMEOUT_MS,
  RETENTION_JOBS,
  RETENTION_QUEUE,
} from '../../infrastructure/queue/queue.constants';
import { RetentionPurgePayload } from '../../infrastructure/queue/queue.types';
import { RetentionService } from '../../modules/retention/application/retention.service';

@Processor(RETENTION_QUEUE, { concurrency: 1 })
export class RetentionProcessor extends InstrumentedWorkerHost<
  Job<RetentionPurgePayload>,
  { outcome: string; counts: Record<string, number> }
> {
  private readonly logger = new Logger(RetentionProcessor.name);

  constructor(private readonly retention: RetentionService) {
    super();
  }

  protected async runJob(
    job: Job<RetentionPurgePayload>,
  ): Promise<{ outcome: string; counts: Record<string, number> }> {
    if (job.name !== RETENTION_JOBS.PURGE) {
      throw new UnrecoverableError(`Unsupported retention job: ${job.name}`);
    }
    const data = job.data;
    if (
      !data ||
      typeof data.correlationId !== 'string' ||
      typeof data.idempotencyKey !== 'string' ||
      !Number.isInteger(data.batchSize) ||
      data.batchSize < 1 ||
      data.batchSize > 5000
    ) {
      throw new UnrecoverableError('Retention purge job payload is invalid.');
    }

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('retention.purge timed out')),
        RETENTION_JOB_TIMEOUT_MS,
      );
    });
    try {
      const counts = await Promise.race([
        this.retention.purge(new Date(), data.batchSize),
        timeout,
      ]);
      this.logger.log(`Retention purge job ${job.id ?? 'unknown'} finished`);
      return { outcome: 'PURGED', counts };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
