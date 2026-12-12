import { Logger, Optional } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import {
  DEFAULT_JOB_TIMEOUT_MS,
  DEFAULT_WORKER_CONCURRENCY,
  MONITORING_JOBS,
  MONITORING_RUN_JOB_TIMEOUT_MS,
  MONITORING_QUEUE,
} from '../../infrastructure/queue/queue.constants';
import {
  MonitoringScanTickPayload,
  RecoverStaleRunsPayload,
  RunMonitoringDomainPayload,
  VerificationRecheckPayload,
} from '../../infrastructure/queue/queue.types';
import { DomainVerificationMaintenanceService } from '../../modules/domains/application/domain-verification-maintenance.service';
import { MonitoringService } from '../../modules/monitoring/application/monitoring.service';

type MonitoringQueueData =
  | MonitoringScanTickPayload
  | RunMonitoringDomainPayload
  | VerificationRecheckPayload
  | RecoverStaleRunsPayload;

@Processor(MONITORING_QUEUE, {
  concurrency: DEFAULT_WORKER_CONCURRENCY,
})
export class MonitoringProcessor extends WorkerHost {
  private readonly logger = new Logger(MonitoringProcessor.name);

  constructor(
    private readonly monitoringService: MonitoringService,
    @Optional()
    private readonly verificationMaintenance?: DomainVerificationMaintenanceService,
  ) {
    super();
  }

  async process(
    job: Job<MonitoringQueueData>,
  ): Promise<{ outcome: string; queued?: number }> {
    const data = job.data as Partial<MonitoringQueueData> | undefined;
    if (!data?.correlationId || !data.idempotencyKey) {
      throw new UnrecoverableError(
        'Invalid monitoring job payload: correlationId and idempotencyKey are required',
      );
    }

    try {
      return await this.withTimeout(
        this.handleJob(job),
        job.name === MONITORING_JOBS.RUN_DOMAIN_CHECK
          ? MONITORING_RUN_JOB_TIMEOUT_MS
          : DEFAULT_JOB_TIMEOUT_MS,
        job.id ?? 'unknown',
      );
    } catch (error) {
      await this.recordFinalRunFailure(job, error);
      throw error;
    }
  }

  /**
   * When a domain run fails for good (retries exhausted or permanent error)
   * the monitor must be moved forward, otherwise its next_scan_at stays on
   * the failed occurrence and the monitor is never scanned again.
   */
  private async recordFinalRunFailure(
    job: Job<MonitoringQueueData>,
    error: unknown,
  ): Promise<void> {
    if (job.name !== MONITORING_JOBS.RUN_DOMAIN_CHECK) {
      return;
    }
    const maxAttempts = job.opts?.attempts ?? 1;
    const isFinal =
      error instanceof UnrecoverableError ||
      job.attemptsMade + 1 >= maxAttempts;
    if (!isFinal) {
      return;
    }
    const payload = job.data as RunMonitoringDomainPayload;
    try {
      await this.monitoringService.recordRunFailure(
        payload.monitoringDomainId,
        error instanceof Error ? error.message : 'unknown error',
      );
    } catch (recordError) {
      this.logger.error(
        `Could not record monitoring failure monitor=${payload.monitoringDomainId}: ${recordError instanceof Error ? recordError.message : 'unknown'}`,
      );
    }
  }

  private async handleJob(
    job: Job<MonitoringQueueData>,
  ): Promise<{ outcome: string; queued?: number }> {
    if (job.name === MONITORING_JOBS.SCAN_TICK) {
      const payload = job.data as MonitoringScanTickPayload;
      const queued = await this.monitoringService.enqueueDueMonitoringScans(
        payload.batchSize || 25,
      );
      this.logger.log(
        `Monitoring tick queued=${queued} correlationId=${payload.correlationId}`,
      );
      return { outcome: 'tick_complete', queued };
    }

    if (job.name === MONITORING_JOBS.RUN_DOMAIN_CHECK) {
      const payload = job.data as RunMonitoringDomainPayload;
      const res = await this.monitoringService.executeMonitoringRun(
        payload.monitoringDomainId,
      );
      this.logger.log(
        `Monitoring run domain=${payload.domain} outcome=${res.outcome} correlationId=${payload.correlationId}`,
      );
      return res;
    }

    if (job.name === MONITORING_JOBS.VERIFICATION_RECHECK) {
      const payload = job.data as VerificationRecheckPayload;
      if (!this.verificationMaintenance) {
        return { outcome: 'skipped_no_maintenance_service' };
      }
      const res = await this.verificationMaintenance.recheckVerifiedDomains(
        payload.batchSize || 25,
      );
      return { outcome: 'recheck_complete', queued: res.checked };
    }

    if (job.name === MONITORING_JOBS.RECOVER_STALE_RUNS) {
      const payload = job.data as RecoverStaleRunsPayload;
      const recovered = await this.monitoringService.recoverStaleMonitoringRuns(
        payload.maxAgeMinutes || 30,
      );
      return { outcome: 'recovery_complete', queued: recovered };
    }

    throw new UnrecoverableError(`Unknown monitoring job name: ${job.name}`);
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
              new Error(
                `Monitoring job ${jobId} timed out after ${timeoutMs}ms`,
              ),
            );
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }
}
