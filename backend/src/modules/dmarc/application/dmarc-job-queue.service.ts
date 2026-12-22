import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import { buildJobPayload } from '../../../infrastructure/queue/job-payload';
import {
  DMARC_REPORT_JOBS,
  DMARC_REPORTS_QUEUE,
} from '../../../infrastructure/queue/queue.constants';

/** The only place DMARC code adds jobs to the BullMQ queue. */
@Injectable()
export class DmarcJobQueueService {
  constructor(
    @InjectQueue(DMARC_REPORTS_QUEUE)
    private readonly queue: Queue,
  ) {}

  /**
   * Adds the processing job for an import. The jobId is deterministic, so a
   * duplicate add is a no-op. `replaceFinished` (used by the recovery sweep)
   * first removes a retained completed/failed job with the same id, because
   * BullMQ silently ignores an add whose id is still stored in Redis.
   * Bounded so a Redis outage fails fast instead of hanging the caller.
   */
  async enqueueImport(
    input: { importId: string; domainId: string; userId: string },
    options: { replaceFinished?: boolean; timeoutMs?: number } = {},
  ): Promise<'ENQUEUED' | 'ALREADY_QUEUED'> {
    const jobId = `dmarc-import-${input.importId}`;
    const timeoutMs = options.timeoutMs ?? 5_000;
    let timer: NodeJS.Timeout | undefined;
    const work = async (): Promise<'ENQUEUED' | 'ALREADY_QUEUED'> => {
      if (options.replaceFinished) {
        const existing = await this.queue.getJob(jobId);
        if (existing) {
          const state = await existing.getState();
          if (state === 'completed' || state === 'failed') {
            await existing.remove();
          } else {
            return 'ALREADY_QUEUED';
          }
        }
      }
      await this.queue.add(
        DMARC_REPORT_JOBS.PROCESS_IMPORT,
        buildJobPayload({
          idempotencyKey: `dmarc-import:${input.importId}`,
          importId: input.importId,
          domainId: input.domainId,
          userId: input.userId,
        }),
        {
          jobId,
          removeOnComplete: { count: 500 },
          removeOnFail: { count: 1000 },
        },
      );
      return 'ENQUEUED';
    };
    try {
      return await Promise.race([
        work(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Queue unavailable (enqueue timed out)')),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async enqueueReprocess(
    domainId: string,
    requestedBefore: string,
    batchNumber: number,
  ): Promise<void> {
    await this.queue.add(
      DMARC_REPORT_JOBS.REPROCESS_DOMAIN,
      buildJobPayload({
        idempotencyKey: `dmarc-reprocess:${domainId}:${requestedBefore}:${batchNumber}`,
        domainId,
        requestedBefore,
        batchNumber,
      }),
      {
        jobId: `dmarc-reprocess-${domainId}-${new Date(requestedBefore).getTime()}-${batchNumber}`,
        removeOnComplete: { count: 200 },
        removeOnFail: { count: 200 },
        attempts: 1,
      },
    );
  }

  /** Domains that already have a reprocess job waiting or running. */
  async findDomainsWithReprocessInFlight(): Promise<Set<string>> {
    const inFlight = new Set<string>();
    const jobs = await this.queue.getJobs(
      ['active', 'waiting', 'delayed', 'prioritized'],
      0,
      999,
    );
    for (const job of jobs) {
      const data = job?.data as { domainId?: string } | undefined;
      if (job?.name === DMARC_REPORT_JOBS.REPROCESS_DOMAIN && data?.domainId) {
        inFlight.add(data.domainId);
      }
    }
    return inFlight;
  }
}
