import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  DIAGNOSTICS_JOBS,
  DIAGNOSTICS_QUEUE,
  MONITORING_JOBS,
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

export const DIAGNOSTICS_HEARTBEAT_SCHEDULER_ID =
  'diagnostics-heartbeat-scheduler';
export const PUBLIC_SCANS_RECOVERY_SCHEDULER_ID =
  'public-scans-queued-recovery-scheduler';
export const PUBLIC_SCANS_CLEANUP_SCHEDULER_ID =
  'public-scans-cleanup-scheduler';
export const MONITORING_SCAN_TICK_SCHEDULER_ID =
  'monitoring-scan-tick-scheduler';
export const VERIFICATION_RECHECK_SCHEDULER_ID =
  'verification-recheck-scheduler';
export const MONITORING_RECOVERY_SCHEDULER_ID = 'monitoring-recovery-scheduler';
export const WEEKLY_SUMMARY_SCHEDULER_ID = 'weekly-summary-scheduler';
export const NOTIFICATION_RECOVERY_SCHEDULER_ID =
  'notification-recovery-scheduler';
export const DMARC_PURGE_SCHEDULER_ID = 'dmarc-purge-scheduler';
export const DMARC_RECOVERY_SCHEDULER_ID = 'dmarc-recovery-scheduler';
export const RETENTION_PURGE_SCHEDULER_ID = 'retention-purge-scheduler';
export const HOSTED_SPF_REFRESH_SCHEDULER_ID = 'hosted-spf-refresh-scheduler';
export const HOSTED_CONNECTION_SCHEDULER_ID = 'hosted-connection-scheduler';
export const DONE_FOR_YOU_SWEEP_SCHEDULER_ID = 'done-for-you-sweep-scheduler';
export const LOOKALIKE_WEEKLY_SCHEDULER_ID = 'lookalike-weekly-scheduler';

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
    @Optional()
    @InjectQueue(MONITORING_QUEUE)
    private readonly monitoringQueue?: Queue,
    @Optional()
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue?: Queue,
    @Optional()
    @InjectQueue(DMARC_REPORTS_QUEUE)
    private readonly dmarcReportsQueue?: Queue,
    @Optional()
    @InjectQueue(RETENTION_QUEUE)
    private readonly retentionQueue?: Queue,
    @Optional()
    @InjectQueue(DONE_FOR_YOU_QUEUE)
    private readonly doneForYouQueue?: Queue,
  ) {}

  async onModuleInit(): Promise<void> {
    const redisReachable = await this.redisService.ping();
    if (!redisReachable) {
      this.logger.warn(
        'Redis is not reachable; skipping recurring job scheduler registration',
      );
      return;
    }

    await this.registerSchedules();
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
        data: {
          ...cleanupPayload,
          correlationId: 'scheduled-public-scan-recovery',
          idempotencyKey: PUBLIC_SCANS_RECOVERY_SCHEDULER_ID,
          batchSize: 200,
        },
      },
    );

    if (this.monitoringQueue) {
      const monitoringTickPayload: MonitoringScanTickPayload = {
        correlationId: 'scheduled-monitoring-tick',
        idempotencyKey: MONITORING_SCAN_TICK_SCHEDULER_ID,
        requestedAt: new Date().toISOString(),
        batchSize: 25,
      };
      await this.monitoringQueue.upsertJobScheduler(
        MONITORING_SCAN_TICK_SCHEDULER_ID,
        { every: 15 * 60 * 1_000 },
        {
          name: MONITORING_JOBS.SCAN_TICK,
          data: monitoringTickPayload,
        },
      );

      const recheckPayload: VerificationRecheckPayload = {
        correlationId: 'scheduled-verification-recheck',
        idempotencyKey: VERIFICATION_RECHECK_SCHEDULER_ID,
        requestedAt: new Date().toISOString(),
        batchSize: 25,
      };
      await this.monitoringQueue.upsertJobScheduler(
        VERIFICATION_RECHECK_SCHEDULER_ID,
        { every: 6 * 60 * 60 * 1_000 },
        {
          name: MONITORING_JOBS.VERIFICATION_RECHECK,
          data: recheckPayload,
        },
      );

      const dailyBase = {
        requestedAt: new Date().toISOString(),
      };
      for (const [id, name, every] of [
        [
          HOSTED_SPF_REFRESH_SCHEDULER_ID,
          MONITORING_JOBS.HOSTED_SPF_REFRESH,
          24 * 60 * 60 * 1_000,
        ],
        [
          HOSTED_CONNECTION_SCHEDULER_ID,
          MONITORING_JOBS.HOSTED_CONNECTION_CHECK,
          24 * 60 * 60 * 1_000,
        ],
        [
          LOOKALIKE_WEEKLY_SCHEDULER_ID,
          MONITORING_JOBS.LOOKALIKE_WEEKLY_TICK,
          24 * 60 * 60 * 1_000,
        ],
      ] as const) {
        await this.monitoringQueue.upsertJobScheduler(
          id,
          { every },
          {
            name,
            data: {
              ...dailyBase,
              correlationId: `scheduled-${id}`,
              idempotencyKey: id,
            },
          },
        );
      }

      const recoveryPayload: RecoverStaleRunsPayload = {
        correlationId: 'scheduled-monitoring-recovery',
        idempotencyKey: MONITORING_RECOVERY_SCHEDULER_ID,
        requestedAt: new Date().toISOString(),
        maxAgeMinutes: 30,
      };
      await this.monitoringQueue.upsertJobScheduler(
        MONITORING_RECOVERY_SCHEDULER_ID,
        { every: 15 * 60 * 1_000 },
        {
          name: MONITORING_JOBS.RECOVER_STALE_RUNS,
          data: recoveryPayload,
        },
      );
    }

    if (this.dmarcReportsQueue) {
      const purgePayload: PurgeExpiredDmarcReportsPayload = {
        correlationId: 'scheduled-dmarc-purge',
        idempotencyKey: DMARC_PURGE_SCHEDULER_ID,
        requestedAt: new Date().toISOString(),
        batchSize: 500,
      };
      await this.dmarcReportsQueue.upsertJobScheduler(
        DMARC_PURGE_SCHEDULER_ID,
        { every: 24 * 60 * 60 * 1_000 },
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
          data: dmarcRecoveryPayload,
        },
      );
    }

    if (this.notificationsQueue) {
      const summaryPayload: SendWeeklySummaryPayload = {
        correlationId: 'scheduled-weekly-summary',
        idempotencyKey: WEEKLY_SUMMARY_SCHEDULER_ID,
        requestedAt: new Date().toISOString(),
        batchSize: 100,
      };
      await this.notificationsQueue.upsertJobScheduler(
        WEEKLY_SUMMARY_SCHEDULER_ID,
        { every: 7 * 24 * 60 * 60 * 1_000 },
        {
          name: NOTIFICATION_JOBS.SEND_WEEKLY_SUMMARY,
          data: summaryPayload,
        },
      );
    }

    if (this.notificationsQueue) {
      await this.notificationsQueue.upsertJobScheduler(
        NOTIFICATION_RECOVERY_SCHEDULER_ID,
        { every: 5 * 60 * 1_000 },
        {
          name: NOTIFICATION_JOBS.RECOVER_PENDING,
          data: {
            correlationId: 'scheduled-notification-recovery',
            idempotencyKey: NOTIFICATION_RECOVERY_SCHEDULER_ID,
            requestedAt: new Date().toISOString(),
          },
        },
      );
    }

    if (this.retentionQueue) {
      const retentionPayload: RetentionPurgePayload = {
        correlationId: 'scheduled-retention-purge',
        idempotencyKey: RETENTION_PURGE_SCHEDULER_ID,
        requestedAt: new Date().toISOString(),
        batchSize: 500,
      };
      await this.retentionQueue.upsertJobScheduler(
        RETENTION_PURGE_SCHEDULER_ID,
        { every: 24 * 60 * 60 * 1_000 },
        {
          name: RETENTION_JOBS.PURGE,
          data: retentionPayload,
        },
      );
    }

    if (this.doneForYouQueue) {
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
      `Registered recurring schedulers "${DIAGNOSTICS_HEARTBEAT_SCHEDULER_ID}" and "${PUBLIC_SCANS_CLEANUP_SCHEDULER_ID}"`,
    );
  }
}
