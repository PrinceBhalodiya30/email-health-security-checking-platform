import { ConfigService } from '@nestjs/config';
import type { ConnectionOptions } from 'bullmq';
import type { RedisOptions } from 'ioredis';

export function buildRedisOptions(configService: ConfigService): RedisOptions {
  const host = configService.get<string>('REDIS_HOST', 'localhost');
  const port = configService.get<number>('REDIS_PORT', 6379);
  const password = configService.get<string>('REDIS_PASSWORD');
  const db = Number(configService.get<number>('REDIS_DB', 0)) || 0;
  const tls = String(configService.get('REDIS_TLS', false)) === 'true';

  return {
    host,
    port,
    ...(db > 0 ? { db } : {}),
    ...(tls ? { tls: { servername: host } } : {}),
    ...(password && password.trim().length > 0 ? { password } : {}),
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    lazyConnect: true,
  };
}

export function buildBullmqConnectionOptions(
  configService: ConfigService,
): ConnectionOptions {
  const host = configService.get<string>('REDIS_HOST', 'localhost');
  const port = configService.get<number>('REDIS_PORT', 6379);
  const password = configService.get<string>('REDIS_PASSWORD');
  const db = Number(configService.get<number>('REDIS_DB', 0)) || 0;
  const tls = String(configService.get('REDIS_TLS', false)) === 'true';

  return {
    host,
    port,
    ...(db > 0 ? { db } : {}),
    ...(tls ? { tls: { servername: host } } : {}),
    ...(password && password.trim().length > 0 ? { password } : {}),
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };
}
