import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../infrastructure/database/prisma.service';
import { OperationalAlertService } from '../infrastructure/monitoring/operational-alert.service';
import { QueueHealthService } from '../infrastructure/queue/queue-health.service';

const CHECK_INTERVAL_MS = 60_000;
const STUCK_WAITING_MS = 10 * 60_000;
/** Only failures inside this window count: old, already-handled failures must not page anyone. */
const RECENT_FAILURE_WINDOW_MS = 60 * 60_000;
const FAILED_SAMPLE_SIZE = 100;

/**
 * Worker-side watchdog. Once a minute it checks the things only the worker can see:
 * PostgreSQL reachability from the worker, failed BullMQ jobs, and jobs stuck waiting
 * (a symptom of stalled processors). Alerts are de-duplicated by OperationalAlertService.
 * A completely dead worker cannot alert on itself; that is detected externally via the
 * worker heartbeat in /api/health/deep (see scripts/uptime-check.js).
 */
@Injectable()
export class OpsWatchdogService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OpsWatchdogService.name);
  private timer?: NodeJS.Timeout;
  private isChecking = false;

  constructor(
    private readonly alerts: OperationalAlertService,
    private readonly queues: QueueHealthService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.check(), CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async check(): Promise<void> {
    if (this.isChecking) {
      return;
    }
    this.isChecking = true;
    try {
      if (!(await this.prisma.checkConnection())) {
        await this.alerts.send({
          severity: 'critical',
          title: 'Worker cannot reach PostgreSQL',
          detail: 'Database connectivity check from the worker failed.',
        });
      }
      const threshold = this.config.get<number>(
        'ALERT_FAILED_JOBS_THRESHOLD',
        5,
      );
      const snapshot = await this.queues.getAllQueuesHealth(FAILED_SAMPLE_SIZE);
      if (!snapshot.redisConnected) {
        await this.alerts.send({
          severity: 'critical',
          title: 'Worker cannot reach Redis',
          detail: 'Redis ping from the worker failed; queues are unavailable.',
        });
        return;
      }
      for (const q of snapshot.queues) {
        const cutoff = Date.now() - RECENT_FAILURE_WINDOW_MS;
        const recentFailed = q.recentFailedJobs.filter(
          (job) => (job.failedAt ?? 0) >= cutoff,
        ).length;
        if (recentFailed >= threshold) {
          await this.alerts.send({
            severity: 'critical',
            title: `Failed jobs in queue ${q.queueName}`,
            detail: `${recentFailed} jobs failed in the last hour (threshold ${threshold}); ${q.counts.failed ?? 0} failed jobs are retained in total. Inspect them in Admin > System.`,
            dedupKey: q.queueName,
          });
        }
        if (
          q.oldestWaitingAgeMs !== null &&
          q.oldestWaitingAgeMs > STUCK_WAITING_MS &&
          q.isPaused !== true
        ) {
          await this.alerts.send({
            severity: 'critical',
            title: `Jobs stuck waiting in queue ${q.queueName}`,
            detail: `Oldest waiting job is ${Math.round(q.oldestWaitingAgeMs / 60_000)} min old; processors may be stalled.`,
            dedupKey: `${q.queueName}:stuck`,
          });
        }
      }
    } catch (error) {
      this.logger.warn(
        `Watchdog check failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    } finally {
      this.isChecking = false;
    }
  }
}
