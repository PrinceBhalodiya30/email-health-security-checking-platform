import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { RedisService } from '../redis/redis.service';
import {
  ALL_QUEUE_NAMES,
  CLOUDFLARE_QUEUE,
  DIAGNOSTICS_QUEUE,
  DMARC_REPORTS_QUEUE,
  DONE_FOR_YOU_QUEUE,
  EXPECTED_SCHEDULER_IDS_BY_QUEUE,
  KnownQueueName,
  MONITORING_MAINTENANCE_QUEUE,
  MONITORING_QUEUE,
  NOTIFICATIONS_QUEUE,
  PUBLIC_SCANS_QUEUE,
  RETENTION_QUEUE,
} from './queue.constants';

export interface QueueHealthReport {
  redisConnected: boolean;
  queueName: string;
  counts?: Record<string, number>;
}

export interface FailedJobSummary {
  id: string | undefined;
  queueName?: string;
  name: string;
  failedReason: string;
  attemptsMade: number;
  timestamp: number;
  /** Epoch ms when the job finally failed (BullMQ finishedOn); null when unknown. */
  failedAt?: number | null;
}

export interface JobSchedulerSummary {
  id: string;
  name: string;
  /** Repeat interval in ms for `every` schedulers. */
  everyMs: number | null;
  /** Cron pattern for pattern schedulers. */
  pattern: string | null;
  /** Epoch ms of the next planned run, when BullMQ reports one. */
  nextRunAt: string | null;
}

export interface QueueHealthEntry {
  queueName: string;
  counts: Record<string, number>;
  isPaused: boolean | null;
  /** Age in ms of the oldest waiting job, null when nothing is waiting. */
  oldestWaitingAgeMs: number | null;
  schedulers: JobSchedulerSummary[];
  recentFailedJobs: FailedJobSummary[];
}

export interface SchedulerRegistrationReport {
  expected: number;
  registered: number;
  missing: string[];
  /** Schedulers present in Redis that the worker no longer defines. */
  unexpected: string[];
  ok: boolean;
}

export interface RedisPolicyReport {
  /** Configured eviction policy, null when it could not be read (e.g. managed Redis hides CONFIG). */
  maxmemoryPolicy: string | null;
  /** False only when the policy was read and is not noeviction. */
  ok: boolean;
}

export interface AllQueuesHealthSnapshot {
  redisConnected: boolean;
  queues: QueueHealthEntry[];
}

@Injectable()
export class QueueHealthService {
  constructor(
    private readonly redisService: RedisService,
    @InjectQueue(DIAGNOSTICS_QUEUE)
    private readonly diagnosticsQueue: Queue,
    @Optional()
    @InjectQueue(PUBLIC_SCANS_QUEUE)
    private readonly publicScansQueue?: Queue,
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
    @InjectQueue(CLOUDFLARE_QUEUE)
    private readonly cloudflareQueue?: Queue,
    @Optional()
    @InjectQueue(DONE_FOR_YOU_QUEUE)
    private readonly doneForYouQueue?: Queue,
    @Optional()
    @InjectQueue(MONITORING_MAINTENANCE_QUEUE)
    private readonly monitoringMaintenanceQueue?: Queue,
  ) {}

  private queueEntries(): Array<{ name: string; queue: Queue | undefined }> {
    const byName: Record<(typeof ALL_QUEUE_NAMES)[number], Queue | undefined> =
      {
        [PUBLIC_SCANS_QUEUE]: this.publicScansQueue,
        [MONITORING_QUEUE]: this.monitoringQueue,
        [MONITORING_MAINTENANCE_QUEUE]: this.monitoringMaintenanceQueue,
        [NOTIFICATIONS_QUEUE]: this.notificationsQueue,
        [DMARC_REPORTS_QUEUE]: this.dmarcReportsQueue,
        [DIAGNOSTICS_QUEUE]: this.diagnosticsQueue,
        [RETENTION_QUEUE]: this.retentionQueue,
        [CLOUDFLARE_QUEUE]: this.cloudflareQueue,
        [DONE_FOR_YOU_QUEUE]: this.doneForYouQueue,
      };
    return ALL_QUEUE_NAMES.map((name) => ({ name, queue: byName[name] }));
  }

  async getAllQueuesHealth(failedLimit = 10): Promise<AllQueuesHealthSnapshot> {
    const redisConnected = await this.redisService.ping();
    const entries = this.queueEntries();

    if (!redisConnected) {
      return {
        redisConnected: false,
        queues: entries
          .filter((e) => Boolean(e.queue))
          .map((e) => ({
            queueName: e.name,
            counts: {},
            isPaused: null,
            oldestWaitingAgeMs: null,
            schedulers: [],
            recentFailedJobs: [],
          })),
      };
    }

    const queues = await Promise.all(
      entries
        .filter((e): e is { name: string; queue: Queue } => Boolean(e.queue))
        .map(async ({ name, queue }): Promise<QueueHealthEntry> => {
          const [counts, failed, isPaused, oldestWaitingAgeMs, schedulers] =
            await Promise.all([
              queue.getJobCounts(
                'waiting',
                'active',
                'completed',
                'failed',
                'delayed',
              ),
              failedLimit > 0 ? queue.getFailed(0, failedLimit - 1) : [],
              this.safe(() => queue.isPaused(), null),
              this.oldestWaitingAge(queue),
              this.listSchedulers(queue),
            ]);
          return {
            queueName: name,
            counts,
            isPaused,
            oldestWaitingAgeMs,
            schedulers,
            recentFailedJobs: failed.map((job) => ({
              id: job.id,
              queueName: name,
              name: job.name,
              failedReason: job.failedReason || 'Unknown error',
              attemptsMade: job.attemptsMade,
              timestamp: job.timestamp,
              failedAt: job.finishedOn ?? null,
            })),
          };
        }),
    );

    return { redisConnected: true, queues };
  }

  /**
   * Compares the schedulers that must exist (EXPECTED_SCHEDULER_IDS_BY_QUEUE)
   * with those actually present in Redis. A worker that booted while Redis was
   * down, or a flushed Redis, shows up here as "missing" instead of silently
   * running with no recurring jobs.
   */
  async getSchedulerRegistration(): Promise<SchedulerRegistrationReport> {
    const missing: string[] = [];
    const unexpected: string[] = [];
    let expected = 0;
    let registered = 0;
    for (const { name, queue } of this.queueEntries()) {
      const wanted = EXPECTED_SCHEDULER_IDS_BY_QUEUE[name as KnownQueueName];
      expected += wanted.length;
      if (!queue) {
        missing.push(...wanted.map((id) => `${name}:${id}`));
        continue;
      }
      const present = await this.listSchedulers(queue);
      const presentIds = new Set(present.map((s) => s.id));
      for (const id of wanted) {
        if (presentIds.has(id)) registered += 1;
        else missing.push(`${name}:${id}`);
      }
      for (const id of presentIds) {
        if (!wanted.includes(id)) unexpected.push(`${name}:${id}`);
      }
    }
    return {
      expected,
      registered,
      missing,
      unexpected,
      ok: missing.length === 0,
    };
  }

  /**
   * BullMQ stores jobs only in Redis; any eviction policy other than
   * noeviction can silently drop queued jobs under memory pressure.
   */
  async getRedisPolicy(): Promise<RedisPolicyReport> {
    try {
      const reply = (await this.redisService
        .getClient()
        .call('CONFIG', 'GET', 'maxmemory-policy')) as unknown;
      const policy =
        Array.isArray(reply) && typeof reply[1] === 'string' ? reply[1] : null;
      return {
        maxmemoryPolicy: policy,
        ok: policy === null || policy === 'noeviction',
      };
    } catch {
      return { maxmemoryPolicy: null, ok: true };
    }
  }

  /**
   * Re-queues one failed job of a registered queue (BullMQ `job.retry()`).
   * Only the known queue names are accepted so the parameter can never address
   * an arbitrary Redis key.
   */
  async retryFailedJob(
    queueName: string,
    jobId: string,
  ): Promise<{ queueName: string; jobId: string; name: string }> {
    const entry = this.queueEntries().find((e) => e.name === queueName);
    if (!entry) {
      throw new BadRequestException(`Unknown queue "${queueName}".`);
    }
    if (!entry.queue) {
      throw new NotFoundException('Queue is not available in this process.');
    }
    const job = await entry.queue.getJob(jobId);
    if (!job) {
      throw new NotFoundException('Job not found.');
    }
    const state = await job.getState();
    if (state !== 'failed') {
      throw new ConflictException(
        `Only failed jobs can be retried; this job is "${state}".`,
      );
    }
    await job.retry('failed');
    return { queueName, jobId, name: job.name };
  }

  private async safe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await fn();
    } catch {
      return fallback;
    }
  }

  private async oldestWaitingAge(queue: Queue): Promise<number | null> {
    return this.safe(async () => {
      // ascending = true returns the oldest waiting job first.
      const jobs = await queue.getJobs(['waiting'], 0, 0, true);
      const oldest = jobs[0];
      return oldest ? Math.max(0, Date.now() - oldest.timestamp) : null;
    }, null);
  }

  private async listSchedulers(queue: Queue): Promise<JobSchedulerSummary[]> {
    return this.safe(async () => {
      const schedulers = await queue.getJobSchedulers(0, 49, true);
      return schedulers.map((s) => ({
        id: s.key,
        name: s.name,
        everyMs: typeof s.every === 'number' ? s.every : null,
        pattern: s.pattern ?? null,
        nextRunAt:
          typeof s.next === 'number' ? new Date(s.next).toISOString() : null,
      }));
    }, []);
  }

  async getHealth(): Promise<QueueHealthReport> {
    const redisConnected = await this.redisService.ping();
    if (!redisConnected) {
      return {
        redisConnected: false,
        queueName: DIAGNOSTICS_QUEUE,
      };
    }

    const counts = await this.diagnosticsQueue.getJobCounts(
      'waiting',
      'active',
      'completed',
      'failed',
      'delayed',
    );

    return {
      redisConnected: true,
      queueName: DIAGNOSTICS_QUEUE,
      counts,
    };
  }

  async getFailedJobs(limit = 20): Promise<FailedJobSummary[]> {
    const redisConnected = await this.redisService.ping();
    if (!redisConnected) {
      return [];
    }

    const failed = await this.diagnosticsQueue.getFailed(0, limit - 1);
    return failed.map((job) => ({
      id: job.id,
      name: job.name,
      failedReason: job.failedReason,
      attemptsMade: job.attemptsMade,
      timestamp: job.timestamp,
    }));
  }
}
