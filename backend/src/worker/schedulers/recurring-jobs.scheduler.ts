import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JobSchedulerTemplateOptions, Queue, RepeatOptions } from 'bullmq';
import {
  DIAGNOSTICS_JOBS,
  DIAGNOSTICS_QUEUE,
  EXPECTED_SCHEDULER_IDS_BY_QUEUE,
  MONITORING_JOBS,
  MONITORING_MAINTENANCE_QUEUE,
  MONITORING_QUEUE,
  NOTIFICATION_JOBS,
  NOTIFICATIONS_QUEUE,
  PUBLIC_SCAN_JOBS,
  PUBLIC_SCANS_QUEUE,
  DMARC_REPORT_JOBS,
  DMARC_REPORTS_QUEUE,
  RETENTION_JOBS,
  RETENTION_QUEUE,
  DONE_FOR_YOU_JOBS,
  DONE_FOR_YOU_QUEUE,
  DIAGNOSTICS_HEARTBEAT_SCHEDULER_ID,
  PUBLIC_SCANS_RECOVERY_SCHEDULER_ID,
  PUBLIC_SCANS_CLEANUP_SCHEDULER_ID,
  MONITORING_SCAN_TICK_SCHEDULER_ID,
  VERIFICATION_RECHECK_SCHEDULER_ID,
  MONITORING_RECOVERY_SCHEDULER_ID,
  WEEKLY_SUMMARY_SCHEDULER_ID,
  NOTIFICATION_RECOVERY_SCHEDULER_ID,
  DMARC_PURGE_SCHEDULER_ID,
  DMARC_RECOVERY_SCHEDULER_ID,
  RETENTION_PURGE_SCHEDULER_ID,
  HOSTED_SPF_REFRESH_SCHEDULER_ID,
  HOSTED_CONNECTION_SCHEDULER_ID,
  DONE_FOR_YOU_SWEEP_SCHEDULER_ID,
  LOOKALIKE_WEEKLY_SCHEDULER_ID,
  KnownQueueName,
} from '../../infrastructure/queue/queue.constants';
import {
  CleanupExpiredScansPayload,
  MonitoringScanTickPayload,
  RecoverStaleRunsPayload,
  RecurringHeartbeatPayload,
  VerificationRecheckPayload,
  SendWeeklySummaryPayload,
  PurgeExpiredDmarcReportsPayload,
  RecoverStuckDmarcImportsPayload,
  RetentionPurgePayload,
} from '../../infrastructure/queue/queue.types';
import { RedisService } from '../../infrastructure/redis/redis.service';

// Scheduler IDs now live in queue.constants (single source of truth shared with
// the health check); re-exported so existing imports keep working.
export {
  DIAGNOSTICS_HEARTBEAT_SCHEDULER_ID,
  PUBLIC_SCANS_RECOVERY_SCHEDULER_ID,
  PUBLIC_SCANS_CLEANUP_SCHEDULER_ID,
  MONITORING_SCAN_TICK_SCHEDULER_ID,
  VERIFICATION_RECHECK_SCHEDULER_ID,
  MONITORING_RECOVERY_SCHEDULER_ID,
  WEEKLY_SUMMARY_SCHEDULER_ID,
  NOTIFICATION_RECOVERY_SCHEDULER_ID,
  DMARC_PURGE_SCHEDULER_ID,
  DMARC_RECOVERY_SCHEDULER_ID,
  RETENTION_PURGE_SCHEDULER_ID,
  HOSTED_SPF_REFRESH_SCHEDULER_ID,
  HOSTED_CONNECTION_SCHEDULER_ID,
  DONE_FOR_YOU_SWEEP_SCHEDULER_ID,
  LOOKALIKE_WEEKLY_SCHEDULER_ID,
};

/** Calendar-based schedules use London time so "daily at 03:00" follows BST/GMT. */
const SCHEDULE_TZ = 'Europe/London';
const cron = (pattern: string): RepeatOptions => ({
  pattern,
  tz: SCHEDULE_TZ,
});
/** Tick/recovery jobs re-run on the next occurrence; retrying them would only stack work. */
const NO_RETRY: JobSchedulerTemplateOptions = { attempts: 1 };

const REGISTRATION_MAX_ATTEMPTS = 8;
const REGISTRATION_BASE_DELAY_MS = 1_000;
const REGISTRATION_MAX_DELAY_MS = 30_000;

/**
 * Worker-only recurring job scheduler.
 * Uses BullMQ upsertJobScheduler so multiple worker instances never create duplicate schedules.
 */
@Injectable()
export class RecurringJobsScheduler implements OnModuleInit {
  private readonly logger = new Logger(RecurringJobsScheduler.name);

  constructor(
    @InjectQueue(DIAGNOSTICS_QUEUE)
    private readonly diagnosticsQueue: Queue,
    @InjectQueue(PUBLIC_SCANS_QUEUE)
    private readonly publicScansQueue: Queue,
    private readonly redisService: RedisService,
    // Queues are NOT optional: QueueModule registers them for the worker, and a
    // missing one must fail at boot rather than silently skip its schedulers.
    @InjectQueue(MONITORING_QUEUE)
    private readonly monitoringQueue: Queue,
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue: Queue,
    @InjectQueue(DMARC_REPORTS_QUEUE)
    private readonly dmarcReportsQueue: Queue,
    @InjectQueue(RETENTION_QUEUE)
    private readonly retentionQueue: Queue,
    @InjectQueue(DONE_FOR_YOU_QUEUE)
    private readonly doneForYouQueue: Queue,
    @InjectQueue(MONITORING_MAINTENANCE_QUEUE)
    private readonly maintenanceQueue: Queue,
    @Optional() private readonly config?: ConfigService,
  ) {}

  /**
   * Registration must not be skipped for the life of the process just because
   * Redis was briefly unavailable at boot: retry with exponential backoff and,
   * if it still fails, throw so the supervisor (systemd) restarts the worker.
   * Under NODE_ENV=test a missing Redis is tolerated (module-boot specs).
   */
  async onModuleInit(): Promise<void> {
    const tolerant = this.config?.get<string>('NODE_ENV') === 'test';
    let lastProblem = 'unknown';
    for (let attempt = 1; attempt <= REGISTRATION_MAX_ATTEMPTS; attempt += 1) {
      try {
        if (await this.redisService.ping()) {
          await this.registerSchedules();
          await this.removeOrphanedSchedulers();
          return;
        }
        lastProblem = 'Redis is not reachable';
      } catch (error) {
        lastProblem = error instanceof Error ? error.message : 'unknown error';
      }
      if (tolerant) {
        this.logger.warn(
          `Skipping recurring job scheduler registration (${lastProblem})`,
        );
        return;
      }
      if (attempt < REGISTRATION_MAX_ATTEMPTS) {
        const delay = Math.min(
          REGISTRATION_MAX_DELAY_MS,
          REGISTRATION_BASE_DELAY_MS * 2 ** (attempt - 1),
        );
        this.logger.warn(
          `Recurring job scheduler registration failed (${lastProblem}); attempt ${attempt}/${REGISTRATION_MAX_ATTEMPTS}, retrying in ${delay}ms`,
        );
        await this.sleep(delay);
      }
    }
    throw new Error(
      `Recurring job scheduler registration failed after ${REGISTRATION_MAX_ATTEMPTS} attempts: ${lastProblem}`,
    );
  }

  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private queuesByName(): Array<{ name: KnownQueueName; queue: Queue }> {
    return [
      { name: DIAGNOSTICS_QUEUE, queue: this.diagnosticsQueue },
      { name: PUBLIC_SCANS_QUEUE, queue: this.publicScansQueue },
      { name: MONITORING_QUEUE, queue: this.monitoringQueue },
      { name: MONITORING_MAINTENANCE_QUEUE, queue: this.maintenanceQueue },
      { name: NOTIFICATIONS_QUEUE, queue: this.notificationsQueue },
      { name: DMARC_REPORTS_QUEUE, queue: this.dmarcReportsQueue },
      { name: RETENTION_QUEUE, queue: this.retentionQueue },
      { name: DONE_FOR_YOU_QUEUE, queue: this.doneForYouQueue },
    ];
  }

  /**
   * Removes schedulers that exist in Redis but are no longer defined (renamed
   * or moved to another queue), otherwise they keep producing jobs forever.
   * Best effort: a failure here must not stop the worker from starting.
   */
  async removeOrphanedSchedulers(): Promise<string[]> {
    const removed: string[] = [];
    for (const { name, queue } of this.queuesByName()) {
      if (typeof queue.getJobSchedulers !== 'function') continue;
      const expected = EXPECTED_SCHEDULER_IDS_BY_QUEUE[name];
      try {
        const present = await queue.getJobSchedulers(0, -1, true);
        for (const scheduler of present) {
          const id = scheduler.key;
          if (id && !expected.includes(id)) {
            await queue.removeJobScheduler(id);
            removed.push(`${name}:${id}`);
            this.logger.warn(
              `Removed orphaned job scheduler "${id}" from queue "${name}"`,
            );
          }
        }
      } catch (error) {
        this.logger.warn(
          `Orphaned scheduler cleanup failed for queue "${name}": ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
    }
    return removed;
  }

  async registerSchedules(): Promise<void> {
    const heartbeatPayload: RecurringHeartbeatPayload = {
      correlationId: 'scheduled-heartbeat',
      idempotencyKey: DIAGNOSTICS_HEARTBEAT_SCHEDULER_ID,
      requestedAt: new Date().toISOString(),
      source: 'worker-scheduler',
    };

    await this.diagnosticsQueue.upsertJobScheduler(
      DIAGNOSTICS_HEARTBEAT_SCHEDULER_ID,
      { every: 15 * 60 * 1_000 },
      {
        name: DIAGNOSTICS_JOBS.RECURRING_HEARTBEAT,
        data: heartbeatPayload,
      },
    );

    const cleanupPayload: CleanupExpiredScansPayload = {
      correlationId: 'scheduled-public-scan-cleanup',
      idempotencyKey: PUBLIC_SCANS_CLEANUP_SCHEDULER_ID,
      requestedAt: new Date().toISOString(),
      batchSize: 500,
    };

    await this.publicScansQueue.upsertJobScheduler(
      PUBLIC_SCANS_CLEANUP_SCHEDULER_ID,
      { every: 60 * 60 * 1_000 },
      {
        name: PUBLIC_SCAN_JOBS.CLEANUP_EXPIRED_SCANS,
        data: cleanupPayload,
      },
    );

    await this.publicScansQueue.upsertJobScheduler(
      PUBLIC_SCANS_RECOVERY_SCHEDULER_ID,
      { every: 5 * 60 * 1_000 },
      {
        name: PUBLIC_SCAN_JOBS.RECOVER_QUEUED_SCANS,
        opts: NO_RETRY,
        data: {
          ...cleanupPayload,
          correlationId: 'scheduled-public-scan-recovery',
          idempotencyKey: PUBLIC_SCANS_RECOVERY_SCHEDULER_ID,
          batchSize: 200,
        },
      },
    );

    const tickBatchSize = this.numberSetting('MONITORING_TICK_BATCH_SIZE', 25);
    const tickMaxBatches = this.numberSetting('MONITORING_TICK_MAX_BATCHES', 8);
    const monitoringTickPayload: MonitoringScanTickPayload = {
      correlationId: 'scheduled-monitoring-tick',
      idempotencyKey: MONITORING_SCAN_TICK_SCHEDULER_ID,
      requestedAt: new Date().toISOString(),
      batchSize: tickBatchSize,
      maxBatches: tickMaxBatches,
    };
    await this.maintenanceQueue.upsertJobScheduler(
      MONITORING_SCAN_TICK_SCHEDULER_ID,
      { every: 15 * 60 * 1_000 },
      {
        name: MONITORING_JOBS.SCAN_TICK,
        data: monitoringTickPayload,
        opts: NO_RETRY,
      },
    );

    const recheckPayload: VerificationRecheckPayload = {
      correlationId: 'scheduled-verification-recheck',
      idempotencyKey: VERIFICATION_RECHECK_SCHEDULER_ID,
      requestedAt: new Date().toISOString(),
      batchSize: 25,
    };
    await this.maintenanceQueue.upsertJobScheduler(
      VERIFICATION_RECHECK_SCHEDULER_ID,
      { every: 6 * 60 * 60 * 1_000 },
      {
        name: MONITORING_JOBS.VERIFICATION_RECHECK,
        data: recheckPayload,
        opts: NO_RETRY,
      },
    );

    const dailyBase = {
      requestedAt: new Date().toISOString(),
    };
    for (const [id, name, pattern] of [
      [
        HOSTED_SPF_REFRESH_SCHEDULER_ID,
        MONITORING_JOBS.HOSTED_SPF_REFRESH,
        '0 3 * * *',
      ],
      [
        HOSTED_CONNECTION_SCHEDULER_ID,
        MONITORING_JOBS.HOSTED_CONNECTION_CHECK,
        '30 3 * * *',
      ],
      [
        LOOKALIKE_WEEKLY_SCHEDULER_ID,
        MONITORING_JOBS.LOOKALIKE_WEEKLY_TICK,
        '0 4 * * *',
      ],
    ] as const) {
      await this.maintenanceQueue.upsertJobScheduler(id, cron(pattern), {
        name,
        data: {
          ...dailyBase,
          correlationId: `scheduled-${id}`,
          idempotencyKey: id,
          ...(id === LOOKALIKE_WEEKLY_SCHEDULER_ID
            ? {
                batchSize: this.numberSetting('LOOKALIKE_TICK_BATCH_SIZE', 200),
              }
            : {}),
        },
        opts: NO_RETRY,
      });
    }

    const recoveryPayload: RecoverStaleRunsPayload = {
      correlationId: 'scheduled-monitoring-recovery',
      idempotencyKey: MONITORING_RECOVERY_SCHEDULER_ID,
      requestedAt: new Date().toISOString(),
      maxAgeMinutes: 30,
    };
    await this.maintenanceQueue.upsertJobScheduler(
      MONITORING_RECOVERY_SCHEDULER_ID,
      { every: 15 * 60 * 1_000 },
      {
        name: MONITORING_JOBS.RECOVER_STALE_RUNS,
        data: recoveryPayload,
        opts: NO_RETRY,
      },
    );

    {
      const purgePayload: PurgeExpiredDmarcReportsPayload = {
        correlationId: 'scheduled-dmarc-purge',
        idempotencyKey: DMARC_PURGE_SCHEDULER_ID,
        requestedAt: new Date().toISOString(),
        batchSize: 500,
      };
      await this.dmarcReportsQueue.upsertJobScheduler(
        DMARC_PURGE_SCHEDULER_ID,
        cron('0 2 * * *'),
        {
          name: DMARC_REPORT_JOBS.PURGE_EXPIRED,
          data: purgePayload,
        },
      );

      const dmarcRecoveryPayload: RecoverStuckDmarcImportsPayload = {
        correlationId: 'scheduled-dmarc-recovery',
        idempotencyKey: DMARC_RECOVERY_SCHEDULER_ID,
        requestedAt: new Date().toISOString(),
        batchSize: 100,
        minAgeMinutes: 10,
        maxAgeHours: 6,
      };
      await this.dmarcReportsQueue.upsertJobScheduler(
        DMARC_RECOVERY_SCHEDULER_ID,
        { every: 5 * 60 * 1_000 },
        {
          name: DMARC_REPORT_JOBS.RECOVER_STUCK_IMPORTS,
          opts: NO_RETRY,
          data: dmarcRecoveryPayload,
        },
      );
    }

    {
      const summaryPayload: SendWeeklySummaryPayload = {
        correlationId: 'scheduled-weekly-summary',
        idempotencyKey: WEEKLY_SUMMARY_SCHEDULER_ID,
        requestedAt: new Date().toISOString(),
        batchSize: 100,
      };
      await this.notificationsQueue.upsertJobScheduler(
        WEEKLY_SUMMARY_SCHEDULER_ID,
        cron('0 8 * * 1'),
        {
          name: NOTIFICATION_JOBS.SEND_WEEKLY_SUMMARY,
          data: summaryPayload,
        },
      );
    }

    {
      await this.notificationsQueue.upsertJobScheduler(
        NOTIFICATION_RECOVERY_SCHEDULER_ID,
        { every: 5 * 60 * 1_000 },
        {
          name: NOTIFICATION_JOBS.RECOVER_PENDING,
          opts: NO_RETRY,
          data: {
            correlationId: 'scheduled-notification-recovery',
            idempotencyKey: NOTIFICATION_RECOVERY_SCHEDULER_ID,
            requestedAt: new Date().toISOString(),
          },
        },
      );
    }

    {
      const retentionPayload: RetentionPurgePayload = {
        correlationId: 'scheduled-retention-purge',
        idempotencyKey: RETENTION_PURGE_SCHEDULER_ID,
        requestedAt: new Date().toISOString(),
        batchSize: 500,
      };
      await this.retentionQueue.upsertJobScheduler(
        RETENTION_PURGE_SCHEDULER_ID,
        cron('30 2 * * *'),
        {
          name: RETENTION_JOBS.PURGE,
          data: retentionPayload,
        },
      );
    }

    {
      await this.doneForYouQueue.upsertJobScheduler(
        DONE_FOR_YOU_SWEEP_SCHEDULER_ID,
        { every: 60 * 60 * 1_000 },
        {
          name: DONE_FOR_YOU_JOBS.SWEEP,
          data: {
            correlationId: 'scheduled-done-for-you-sweep',
            idempotencyKey: DONE_FOR_YOU_SWEEP_SCHEDULER_ID,
            requestedAt: new Date().toISOString(),
            batchSize: 100,
          },
        },
      );
    }

    this.logger.log(
      `Registered ${Object.values(EXPECTED_SCHEDULER_IDS_BY_QUEUE).reduce((n, ids) => n + ids.length, 0)} recurring job schedulers`,
    );
  }

  private numberSetting(key: string, fallback: number): number {
    const value = Number(this.config?.get<number>(key, fallback));
    return Number.isInteger(value) && value >= 1 ? value : fallback;
  }
}
