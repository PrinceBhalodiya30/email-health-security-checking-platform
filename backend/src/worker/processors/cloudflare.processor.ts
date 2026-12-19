import { Processor } from '@nestjs/bullmq';
import { InstrumentedWorkerHost } from '../../infrastructure/queue/instrumented-worker-host';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import {
  CLOUDFLARE_JOBS,
  CLOUDFLARE_QUEUE,
  CLOUDFLARE_VERIFY_TIMEOUT_MS,
} from '../../infrastructure/queue/queue.constants';
import { CloudflareVerifyChangePayload } from '../../infrastructure/queue/queue.types';
import { CloudflareService } from '../../modules/cloudflare/application/cloudflare.service';

/** Re-checks DNS changes that Cloudflare accepted but could not be confirmed yet. */
@Processor(CLOUDFLARE_QUEUE, { concurrency: 3 })
export class CloudflareProcessor extends InstrumentedWorkerHost<
  Job<CloudflareVerifyChangePayload>,
  { outcome: string }
> {
  private readonly logger = new Logger(CloudflareProcessor.name);

  constructor(private readonly cloudflare: CloudflareService) {
    super();
  }

  protected async runJob(
    job: Job<CloudflareVerifyChangePayload>,
  ): Promise<{ outcome: string }> {
    if (job.name !== CLOUDFLARE_JOBS.VERIFY_CHANGE) {
      throw new UnrecoverableError(`Unsupported cloudflare job: ${job.name}`);
    }
    const data = job.data;
    if (
      !data ||
      typeof data.changeId !== 'string' ||
      typeof data.workspaceId !== 'string' ||
      typeof data.domainId !== 'string' ||
      typeof data.correlationId !== 'string' ||
      typeof data.idempotencyKey !== 'string'
    ) {
      throw new UnrecoverableError('Cloudflare verify job payload is invalid.');
    }
    const attempts = job.opts.attempts ?? 1;
    const final = job.attemptsMade + 1 >= attempts;

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('cloudflare.verify-change timed out')),
        CLOUDFLARE_VERIFY_TIMEOUT_MS,
      );
    });
    try {
      const outcome = await Promise.race([
        this.cloudflare.recheckChange(data.changeId, { final }),
        timeout,
      ]);
      if (outcome === 'RETRY') {
        // Throwing hands the job back to BullMQ's exponential backoff.
        throw new Error('DNS change not confirmed yet');
      }
      this.logger.log(
        `Cloudflare verify job ${job.id ?? 'unknown'} finished: ${outcome}`,
      );
      return { outcome };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
