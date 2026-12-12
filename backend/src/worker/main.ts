import { INestApplicationContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { StructuredLoggerService } from '../common/logger/structured-logger.service';
import { WorkerModule } from './worker.module';

const SHUTDOWN_TIMEOUT_MS = 20_000;

export async function createWorkerContext(): Promise<{
  app: INestApplicationContext;
  logger: StructuredLoggerService;
}> {
  const logger = new StructuredLoggerService('worker');
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    bufferLogs: true,
  });

  app.useLogger(logger);
  app.enableShutdownHooks();

  return { app, logger };
}

async function bootstrap(): Promise<void> {
  const { app, logger } = await createWorkerContext();
  const configService = app.get(ConfigService);
  const nodeEnv = configService.get<string>('NODE_ENV', 'development');

  logger.log(
    `Worker application context initialized (${nodeEnv}); ready for BullMQ processors`,
    'WorkerBootstrap',
  );

  // Keep the worker process alive until BullMQ/Redis event loops are registered in later phases.
  const keepAliveTimer = setInterval(() => undefined, 60_000);

  let isShuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;
    clearInterval(keepAliveTimer);
    logger.log(
      `Received ${signal}, shutting down worker context...`,
      'WorkerBootstrap',
    );
    // A graceful close waits for active jobs (up to the job timeout). If that
    // hangs, exit anyway: BullMQ's stalled-job check re-queues the job, whereas a
    // half-closed worker would keep its lock and leave the scan stuck in QUEUED.
    const forceExit = setTimeout(() => {
      logger.error(
        'Graceful shutdown timed out; forcing exit',
        undefined,
        'WorkerBootstrap',
      );
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExit.unref();
    await app.close();
    process.exit(0);
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  // Windows: closing the terminal window sends SIGHUP/SIGBREAK, not SIGTERM.
  process.once('SIGHUP', () => {
    void shutdown('SIGHUP');
  });
  process.once('SIGBREAK', () => {
    void shutdown('SIGBREAK');
  });
}

if (require.main === module) {
  void bootstrap();
}
