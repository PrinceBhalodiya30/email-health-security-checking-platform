import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiProperty } from '@nestjs/swagger';
import { PrismaService } from '../infrastructure/database/prisma.service';
import { QueueHealthService } from '../infrastructure/queue/queue-health.service';
import {
  WORKER_HEARTBEAT_KEY_PREFIX,
  WORKER_HEARTBEAT_TTL_SECONDS,
} from '../infrastructure/queue/queue.constants';
import { RedisService } from '../infrastructure/redis/redis.service';

export type DependencyState = 'up' | 'down';

export class ReadinessChecksDto {
  @ApiProperty({ enum: ['up', 'down'], example: 'up' })
  database!: DependencyState;

  @ApiProperty({ enum: ['up', 'down'], example: 'up' })
  redis!: DependencyState;
}

export class ReadinessStatusDto {
  @ApiProperty({ enum: ['ok', 'unavailable'], example: 'ok' })
  status!: 'ok' | 'unavailable';

  @ApiProperty({ type: ReadinessChecksDto })
  checks!: ReadinessChecksDto;
}

const READINESS_TIMEOUT_MS = 2000;

async function withTimeoutBool(
  promise: Promise<boolean>,
  timeoutMs: number,
): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } catch {
    return false;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export class HealthStatusDto {
  @ApiProperty({ example: 'ok' })
  status!: 'ok';

  @ApiProperty({ example: 'email-health-api' })
  service!: string;

  @ApiProperty({ example: 'development' })
  environment!: string;

  @ApiProperty({ example: '2026-11-30T09:30:00.000Z' })
  timestamp!: string;

  @ApiProperty({ example: 12.345 })
  uptimeSeconds!: number;
}

@Injectable()
export class HealthService {
  constructor(
    private readonly configService: ConfigService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly queues?: QueueHealthService,
  ) {}

  getHealth(): HealthStatusDto {
    return {
      status: 'ok',
      service: 'email-health-api',
      environment: this.configService.get<string>('NODE_ENV', 'development'),
      timestamp: new Date().toISOString(),
      uptimeSeconds: Number(process.uptime().toFixed(3)),
    };
  }

  async getReadiness(): Promise<ReadinessStatusDto> {
    const [dbUp, redisUp] = await Promise.all([
      this.prisma
        ? withTimeoutBool(this.prisma.checkConnection(), READINESS_TIMEOUT_MS)
        : Promise.resolve(false),
      this.redis
        ? withTimeoutBool(this.redis.ping(), READINESS_TIMEOUT_MS)
        : Promise.resolve(false),
    ]);

    const database: DependencyState = dbUp ? 'up' : 'down';
    const redis: DependencyState = redisUp ? 'up' : 'down';

    return {
      status: dbUp && redisUp ? 'ok' : 'unavailable',
      checks: { database, redis },
    };
  }

  /**
   * Deep check for external uptime monitors: database, Redis, at least one live worker
   * heartbeat, and BullMQ failed-job counts. Everything is measured, nothing assumed:
   * an unreachable dependency is reported as "down", never as "ok".
   */
  async getDeepHealth(): Promise<DeepHealthDto> {
    const base = await this.getReadiness();
    const workers = await this.countLiveWorkers();
    const failedJobs: Record<string, number> = {};
    if (this.queues && base.checks.redis === 'up') {
      try {
        const snap = await this.queues.getAllQueuesHealth(0);
        for (const q of snap.queues)
          failedJobs[q.queueName] = q.counts.failed ?? 0;
      } catch {
        // queue stats are informational; readiness already covers Redis
      }
    }
    const workerState: DependencyState = workers > 0 ? 'up' : 'down';
    return {
      status:
        base.status === 'ok' && workerState === 'up' ? 'ok' : 'unavailable',
      checks: { ...base.checks, worker: workerState },
      liveWorkers: workers,
      failedJobs,
      timestamp: new Date().toISOString(),
    };
  }

  private async countLiveWorkers(): Promise<number> {
    if (!this.redis) return 0;
    try {
      const client = this.redis.getClient();
      const keys: string[] = [];
      let cursor = '0';
      let guard = 0;
      do {
        const [next, batch] = await client.scan(
          cursor,
          'MATCH',
          `${WORKER_HEARTBEAT_KEY_PREFIX}*`,
          'COUNT',
          100,
        );
        cursor = next;
        keys.push(...batch);
        guard += 1;
      } while (cursor !== '0' && guard < 20);
      if (keys.length === 0) return 0;
      const values = await client.mget(keys);
      const now = Date.now();
      return values.filter((raw) => {
        if (!raw) return false;
        try {
          const at = Date.parse(
            (JSON.parse(raw) as { lastHeartbeatAt?: string }).lastHeartbeatAt ??
              '',
          );
          return (
            Number.isFinite(at) &&
            (now - at) / 1000 <= WORKER_HEARTBEAT_TTL_SECONDS
          );
        } catch {
          return false;
        }
      }).length;
    } catch {
      return 0;
    }
  }
}

export class DeepHealthDto {
  @ApiProperty({ enum: ['ok', 'unavailable'] })
  status!: 'ok' | 'unavailable';

  @ApiProperty()
  checks!: ReadinessChecksDto & { worker: DependencyState };

  @ApiProperty()
  liveWorkers!: number;

  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  failedJobs!: Record<string, number>;

  @ApiProperty()
  timestamp!: string;
}
