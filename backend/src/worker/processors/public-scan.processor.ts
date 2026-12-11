import {
  InjectQueue,
  OnWorkerEvent,
  Processor,
  WorkerHost,
} from '@nestjs/bullmq';
import { Inject, Logger, Optional } from '@nestjs/common';
import { Job, Queue, UnrecoverableError } from 'bullmq';
import {
  DEFAULT_WORKER_CONCURRENCY,
  PUBLIC_SCAN_JOB_TIMEOUT_MS,
  PUBLIC_SCAN_JOBS,
  PUBLIC_SCANS_QUEUE,
} from '../../infrastructure/queue/queue.constants';
import {
  classifyJobError,
  JobErrorKind,
  TransientJobError,
} from '../../infrastructure/queue/queue-error.classifier';
import {
  CleanupExpiredScansPayload,
  RunPublicScanPayload,
} from '../../infrastructure/queue/queue.types';
import {
  PUBLIC_SCAN_REPOSITORY,
  PublicScanRepositoryPort,
} from '../../modules/public-scans/domain/public-scan.repository.port';
import { ScanOrchestratorService } from '../../modules/scanner/application/scan-orchestrator.service';

const QUEUED_RECOVERY_GRACE_MINUTES = 2;
const QUEUED_GIVE_UP_MINUTES = 15;

type PublicScanQueueData = RunPublicScanPayload | CleanupExpiredScansPayload;

@Processor(PUBLIC_SCANS_QUEUE, {
  concurrency: DEFAULT_WORKER_CONCURRENCY,
})
export class PublicScanProcessor extends WorkerHost {
  private readonly logger = new Logger(PublicScanProcessor.name);

  constructor(
    @Inject(PUBLIC_SCAN_REPOSITORY)
    private readonly scanRepository: PublicScanRepositoryPort,
    private readonly scanOrchestrator: ScanOrchestratorService,
    @Optional()
    @InjectQueue(PUBLIC_SCANS_QUEUE)
    private readonly publicScansQueue?: Queue,
  ) {
    super();
  }

  async process(
    job: Job<PublicScanQueueData>,
  ): Promise<{ outcome: string; deletedCount?: number }> {
    this.validatePayload(job);

    return this.withTimeout(
      this.handleJob(job),
      PUBLIC_SCAN_JOB_TIMEOUT_MS,
      job.id ?? 'unknown',
    );
  }

  private async handleJob(
    job: Job<PublicScanQueueData>,
  ): Promise<{ outcome: string; deletedCount?: number }> {
    if (job.name === PUBLIC_SCAN_JOBS.CLEANUP_EXPIRED_SCANS) {
      return this.handleCleanupJob(job.data as CleanupExpiredScansPayload);
    }

    if (job.name === PUBLIC_SCAN_JOBS.RECOVER_QUEUED_SCANS) {
      return this.handleRecoverQueuedScans(
        job.data as CleanupExpiredScansPayload,
      );
    }

    if (job.name === PUBLIC_SCAN_JOBS.RUN_PUBLIC_SCAN) {
      return this.handleRunPublicScanJob(
        job.data as RunPublicScanPayload,
        job.attemptsMade > 0,
      );
    }

    throw new UnrecoverableError(`Unknown public scan job name: ${job.name}`);
  }

  private async handleCleanupJob(
    data: CleanupExpiredScansPayload,
  ): Promise<{ outcome: string; deletedCount: number }> {
    const batchSize =
      typeof data.batchSize === 'number' && data.batchSize > 0
        ? data.batchSize
        : 500;
    const recoveredCount = await this.scanRepository.recoverStaleScans(
      15,
      batchSize,
    );
    const deletedCount =
      await this.scanRepository.deleteExpiredAnonymousScans(batchSize);

    this.logger.log(
      `Expired anonymous scan cleanup complete deletedCount=${deletedCount} recoveredStaleCount=${recoveredCount} correlationId=${data.correlationId}`,
    );
    return { outcome: 'cleaned', deletedCount };
  }

  /**
   * Safety net for scans left QUEUED without a live BullMQ job (for example the
   * worker died before the terminal-failure handler could persist FAILED, or the
   * job was lost). Idempotent: the job id is deterministic per scan, so a
   * re-enqueue never creates a second run.
   */
  private async handleRecoverQueuedScans(
    data: CleanupExpiredScansPayload,
  ): Promise<{ outcome: string; deletedCount?: number }> {
    if (!this.publicScansQueue) {
      return { outcome: 'skipped_no_queue' };
    }
    const batchSize =
      typeof data.batchSize === 'number' && data.batchSize > 0
        ? data.batchSize
        : 200;
    const candidates = await this.scanRepository.findQueuedScansOlderThan(
      QUEUED_RECOVERY_GRACE_MINUTES,
      batchSize,
    );
    let requeued = 0;
    let failed = 0;

    for (const scan of candidates) {
      const jobId = `public-scan-${scan.id}`;
      const job = await this.publicScansQueue.getJob(jobId);
      const state = job ? await job.getState() : 'missing';
      if (state !== 'missing' && state !== 'failed') {
        continue; // waiting/active/delayed/completed: normal lifecycle owns it
      }
      const ageMs = Date.now() - scan.createdAt.getTime();
      if (state === 'failed' || ageMs >= QUEUED_GIVE_UP_MINUTES * 60_000) {
        await this.scanRepository.markFailed(
          scan.id,
          state === 'failed'
            ? 'Scan processing failed after maximum retry attempts'
            : 'Scan timed out or failed to start; please retry',
        );
        failed += 1;
        continue;
      }
      const payload: RunPublicScanPayload = {
        scanId: scan.id,
        normalizedDomain: scan.normalizedDomain,
        correlationId: scan.correlationId ?? `recovered-${scan.id}`,
        idempotencyKey: jobId,
        requestedAt: scan.createdAt.toISOString(),
      };
      await this.publicScansQueue.add(
        PUBLIC_SCAN_JOBS.RUN_PUBLIC_SCAN,
        payload,
        { jobId },
      );
      requeued += 1;
    }

    this.logger.log(
      `Queued public scan recovery checked=${candidates.length} requeued=${requeued} markedFailed=${failed} correlationId=${data.correlationId}`,
    );
    return { outcome: 'recovered', deletedCount: failed };
  }

  private async handleRunPublicScanJob(
    data: RunPublicScanPayload,
    isRetry: boolean,
  ): Promise<{ outcome: string }> {
    const scan = await this.scanRepository.findById(data.scanId);

    if (!scan) {
      this.logger.warn(
        `Skipping missing public scan=${data.scanId} correlationId=${data.correlationId}`,
      );
      return { outcome: 'skipped_missing' };
    }

    const isExpiredAnonymous =
      scan.expiresAt !== null &&
      scan.expiresAt.getTime() <= Date.now() &&
      scan.userId === null;

    if (isExpiredAnonymous) {
      this.logger.warn(
        `Skipping expired anonymous scan=${data.scanId} correlationId=${data.correlationId}`,
      );
      return { outcome: 'skipped_expired' };
    }

    // Idempotency & fencing: first attempt only transitions QUEUED -> RUNNING;
    // BullMQ retries (attemptsMade > 0) may resume a crashed RUNNING scan and
    // acquire a fresh started_at lease timestamp to fence out stalled workers.
    const leaseStartedAt = await this.scanRepository.markRunning(
      scan.id,
      isRetry,
    );
    if (!leaseStartedAt) {
      this.logger.log(
        `Skipping already processed/running scan=${scan.id} status=${scan.status} correlationId=${data.correlationId}`,
      );
      return { outcome: 'skipped_idempotent' };
    }

    const outcome = await this.scanOrchestrator.runScan({
      scanId: scan.id,
      domain: data.normalizedDomain,
      domainId: null,
      expectedStartedAt: leaseStartedAt,
    });

    if (!outcome.committed) {
      this.logger.warn(
        `Fenced out stale worker commit for scan=${scan.id} correlationId=${data.correlationId}`,
      );
      return { outcome: 'fenced_stale_worker' };
    }

    this.logger.log(
      `Public scan completed status=${outcome.scores.finalScanStatus} scoreTotal=${outcome.scores.scoreTotal ?? 'null'} checks=${outcome.checksCount} findings=${outcome.findingsCount} scan=${scan.id} domain=${data.normalizedDomain} correlationId=${data.correlationId}`,
    );
    return {
      outcome:
        outcome.scores.finalScanStatus === 'COMPLETE'
          ? 'completed'
          : 'partial_completed',
    };
  }

  private validatePayload(job: Job<PublicScanQueueData>): void {
    const data = job.data as Partial<PublicScanQueueData> | undefined;
    if (!data?.correlationId || !data.idempotencyKey) {
      throw new UnrecoverableError(
        'Invalid public scan payload: correlationId and idempotencyKey are required',
      );
    }

    if (job.name === PUBLIC_SCAN_JOBS.RUN_PUBLIC_SCAN) {
      const scanData = data as Partial<RunPublicScanPayload>;
      if (!scanData.scanId || !scanData.normalizedDomain) {
        throw new UnrecoverableError(
          'Invalid public scan payload: scanId and normalizedDomain are required',
        );
      }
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
                `Public scan job ${jobId} timed out after ${timeoutMs}ms`,
              ),
            );
          }, timeoutMs);
        }),
      ]);
    } catch (error) {
      if (error instanceof UnrecoverableError) {
        throw error;
      }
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

  @OnWorkerEvent('completed')
  onCompleted(job: Job<PublicScanQueueData>): void {
    this.logger.log(
      `Public scan job completed: name=${job.name} id=${job.id} correlationId=${job.data?.correlationId ?? 'unknown'}`,
    );
  }

  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<PublicScanQueueData> | undefined,
    error: Error,
  ): Promise<void> {
    this.logger.error(
      `Public scan job failed: name=${job?.name ?? 'unknown'} id=${job?.id ?? 'unknown'} attemptsMade=${job?.attemptsMade ?? 0} correlationId=${job?.data?.correlationId ?? 'unknown'} reason=${error.message}`,
    );

    if (
      job?.name !== PUBLIC_SCAN_JOBS.RUN_PUBLIC_SCAN ||
      !('scanId' in job.data)
    ) {
      return;
    }

    const maxAttempts = job.opts?.attempts ?? 1;
    const isTerminal =
      error instanceof UnrecoverableError || job.attemptsMade >= maxAttempts;

    if (!isTerminal) {
      return;
    }

    try {
      await this.scanRepository.markFailed(
        job.data.scanId,
        'Scan processing failed after maximum retry attempts',
      );
    } catch (persistError) {
      this.logger.error(
        `Failed to mark scan=${job.data.scanId} as FAILED after retry exhaustion: ${persistError instanceof Error ? persistError.message : 'unknown error'}`,
      );
    }
  }
}
