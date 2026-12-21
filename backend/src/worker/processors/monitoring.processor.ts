import { Logger, Optional } from '@nestjs/common';
import { Processor } from '@nestjs/bullmq';
import { InstrumentedWorkerHost } from '../../infrastructure/queue/instrumented-worker-host';
import { Job, UnrecoverableError } from 'bullmq';
import {
  DEFAULT_JOB_TIMEOUT_MS,
  DEFAULT_WORKER_CONCURRENCY,
  MONITORING_JOBS,
  MONITORING_MAINTENANCE_QUEUE,
  MONITORING_RUN_JOB_TIMEOUT_MS,
  MONITORING_QUEUE,
} from '../../infrastructure/queue/queue.constants';
import {
  MonitoringScanTickPayload,
  HostedDnsMaintenancePayload,
  LookalikeWeeklyDomainPayload,
  RecoverStaleRunsPayload,
  RunMonitoringDomainPayload,
  VerificationRecheckPayload,
} from '../../infrastructure/queue/queue.types';
import { DomainVerificationMaintenanceService } from '../../modules/domains/application/domain-verification-maintenance.service';
import { HostedConnectionService } from '../../modules/hosted-dns/application/hosted-connection.service';
import { HostedDnsService } from '../../modules/hosted-dns/application/hosted-dns.service';
import { LookalikeMonitorService } from '../../modules/monitoring/application/lookalike-monitor.service';
import { MonitoringService } from '../../modules/monitoring/application/monitoring.service';

type MonitoringQueueData =
  | MonitoringScanTickPayload
  | RunMonitoringDomainPayload
  | VerificationRecheckPayload
  | RecoverStaleRunsPayload
  | HostedDnsMaintenancePayload
  | LookalikeWeeklyDomainPayload;

/** MONITORING_WORKER_CONCURRENCY (validated in env.validation) tunes per-domain run throughput. */
function runConcurrency(): number {
  const raw = Number(process.env.MONITORING_WORKER_CONCURRENCY);
  return Number.isInteger(raw) && raw >= 1 && raw <= 50
    ? raw
    : DEFAULT_WORKER_CONCURRENCY;
}

/** Per-domain runs only (RUN_DOMAIN_CHECK, LOOKALIKE_WEEKLY_DOMAIN). */
@Processor(MONITORING_QUEUE, {
  concurrency: runConcurrency(),
})
export class MonitoringProcessor extends InstrumentedWorkerHost<
  Job<MonitoringQueueData>,
  { outcome: string; queued?: number }
> {
  private readonly logger = new Logger(MonitoringProcessor.name);

  constructor(
    private readonly monitoringService: MonitoringService,
    @Optional()
    private readonly verificationMaintenance?: DomainVerificationMaintenanceService,
    @Optional() private readonly hostedDns?: HostedDnsService,
    @Optional() private readonly hostedConnections?: HostedConnectionService,
    @Optional() private readonly lookalikes?: LookalikeMonitorService,
  ) {
    super();
  }

  protected async runJob(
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
        job.name === MONITORING_JOBS.RUN_DOMAIN_CHECK ||
          job.name === MONITORING_JOBS.SCAN_TICK ||
          job.name === MONITORING_JOBS.RECOVER_STALE_RUNS ||
          job.name === MONITORING_JOBS.LOOKALIKE_WEEKLY_DOMAIN ||
          job.name === MONITORING_JOBS.HOSTED_CONNECTION_CHECK ||
          job.name === MONITORING_JOBS.HOSTED_SPF_REFRESH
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
      const { queued, batches, exhausted } =
        await this.monitoringService.drainDueMonitoringScans(
          payload.batchSize || 25,
          payload.maxBatches || 8,
        );
      this.logger.log(
        `Monitoring tick queued=${queued} batches=${batches} drained=${exhausted} correlationId=${payload.correlationId}`,
      );
      await this.monitoringService.reportOverdueLag();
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
      // Resubscribe sweep: monitors paused by the subscription trigger resume
      // once the workspace holds a live Protect subscription again.
      const resumed =
        await this.monitoringService.resumeSubscriptionPausedMonitorsSweep();
      if (resumed > 0) {
        this.logger.log(`Recovery resumed ${resumed} paused monitor(s)`);
      }
      return { outcome: 'recovery_complete', queued: recovered };
    }

    if (job.name === MONITORING_JOBS.HOSTED_SPF_REFRESH) {
      const res = await this.hostedDns?.refreshSpfRecords();
      return { outcome: 'hosted_spf_refreshed', queued: res?.refreshed ?? 0 };
    }

    if (job.name === MONITORING_JOBS.HOSTED_CONNECTION_CHECK) {
      const res = await this.hostedConnections?.checkAll();
      return {
        outcome: 'hosted_connections_checked',
        queued: res?.checked ?? 0,
      };
    }

    if (job.name === MONITORING_JOBS.LOOKALIKE_WEEKLY_TICK) {
      const queued =
        (await this.lookalikes?.enqueueDue(
          (job.data as { batchSize?: number }).batchSize || 200,
        )) ?? 0;
      return { outcome: 'lookalike_tick_complete', queued };
    }

    if (job.name === MONITORING_JOBS.LOOKALIKE_WEEKLY_DOMAIN) {
      const payload = job.data as LookalikeWeeklyDomainPayload;
      if (typeof payload.domainId !== 'string' || !payload.domainId) {
        throw new UnrecoverableError('Look-alike job requires domainId');
      }
      const res = await this.lookalikes?.scanDomain(payload.domainId);
      return {
        outcome: res?.outcome ?? 'skipped_no_service',
        queued: res?.newCount ?? 0,
      };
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

/**
 * Maintenance jobs (scheduler tick, recovery, re-verification, hosted DNS,
 * look-alike tick) on a dedicated queue and worker so they never wait behind,
 * or occupy a slot needed by, per-domain monitoring runs. Same handlers and
 * dependencies; only the queue and concurrency differ. Reflect metadata
 * (constructor injection) is inherited from MonitoringProcessor.
 */
@Processor(MONITORING_MAINTENANCE_QUEUE, { concurrency: 2 })
export class MonitoringMaintenanceProcessor extends MonitoringProcessor {}
