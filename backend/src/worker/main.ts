import { INestApplicationContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { WorkerModule } from './worker.module';

// Must exceed long-running active jobs (scans/monitoring 120s, DFY follow-up 180s)
// so deploys drain cleanly instead of abruptly aborting in-flight work.
const SHUTDOWN_TIMEOUT_MS = 180_000;

export async function createWorkerContext(): Promise<{
  app: INestApplicationContext;
  logger: Logger;
}> {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    bufferLogs: true,
  });
  const logger = app.get(Logger);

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

  let isShuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;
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
    try {
      await app.close();
      process.exit(0);
    } catch (error) {
      logger.error(
        `Error during worker shutdown: ${error instanceof Error ? error.message : 'unknown'}`,
        undefined,
        'WorkerBootstrap',
      );
      process.exit(1);
    }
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
