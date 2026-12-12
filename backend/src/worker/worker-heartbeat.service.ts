import { hostname } from 'node:os';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  ALL_QUEUE_NAMES,
  WORKER_HEARTBEAT_INTERVAL_MS,
  WORKER_HEARTBEAT_KEY_PREFIX,
  WORKER_HEARTBEAT_TTL_SECONDS,
} from '../infrastructure/queue/queue.constants';
import { RedisService } from '../infrastructure/redis/redis.service';

export interface WorkerHeartbeat {
  id: string;
  hostname: string;
  pid: number;
  startedAt: string;
  lastHeartbeatAt: string;
  uptimeSeconds: number;
  version: string;
  nodeEnv: string;
  queues: string[];
}

/**
 * Worker-only liveness signal. Writes `worker:heartbeat:<hostname>-<pid>` to
 * Redis every ~15s with a 45s TTL; the API reads these keys (never writes) so
 * an admin can see which workers are alive. A crashed worker simply expires;
 * a graceful shutdown removes its key immediately. No business data lives here.
 */
@Injectable()
export class WorkerHeartbeatService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkerHeartbeatService.name);
  private readonly startedAt = new Date();
  private readonly workerId = `${hostname()}-${process.pid}`;
  private timer?: NodeJS.Timeout;

  constructor(private readonly redisService: RedisService) {}

  get key(): string {
    return `${WORKER_HEARTBEAT_KEY_PREFIX}${this.workerId}`;
  }

  async onModuleInit(): Promise<void> {
    await this.beat();
    this.timer = setInterval(() => {
      void this.beat();
    }, WORKER_HEARTBEAT_INTERVAL_MS);
    this.timer.unref();
  }

  buildPayload(now: Date = new Date()): WorkerHeartbeat {
    return {
      id: this.workerId,
      hostname: hostname(),
      pid: process.pid,
      startedAt: this.startedAt.toISOString(),
      lastHeartbeatAt: now.toISOString(),
      uptimeSeconds: Math.round(
        (now.getTime() - this.startedAt.getTime()) / 1000,
      ),
      version: process.env.npm_package_version ?? 'unknown',
      nodeEnv: process.env.NODE_ENV ?? 'development',
      queues: [...ALL_QUEUE_NAMES],
    };
  }

  async beat(): Promise<void> {
    try {
      await this.redisService
        .getClient()
        .set(
          this.key,
          JSON.stringify(this.buildPayload()),
          'EX',
          WORKER_HEARTBEAT_TTL_SECONDS,
        );
    } catch (error) {
      // Liveness reporting must never take the worker down.
      this.logger.warn(
        `Worker heartbeat failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    try {
      await this.redisService.getClient().del(this.key);
    } catch {
      // Key expires on its own after the TTL.
    }
  }
}
