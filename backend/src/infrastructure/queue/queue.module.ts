import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { buildBullmqConnectionOptions } from '../redis/redis.config';
import {
  DEFAULT_QUEUE_JOB_OPTIONS,
  DIAGNOSTICS_QUEUE,
  MONITORING_QUEUE,
  MONITORING_MAINTENANCE_QUEUE,
  NOTIFICATIONS_QUEUE,
  PUBLIC_SCANS_QUEUE,
  DMARC_REPORTS_QUEUE,
  RETENTION_QUEUE,
  CLOUDFLARE_QUEUE,
  DONE_FOR_YOU_QUEUE,
} from './queue.constants';
import { QueueHealthService } from './queue-health.service';

/**
 * Shared BullMQ configuration imported by both API (producer) and Worker (consumer).
 * Processors MUST NOT be registered in this module.
 */
@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        connection: buildBullmqConnectionOptions(configService),
        defaultJobOptions: DEFAULT_QUEUE_JOB_OPTIONS,
      }),
    }),
    BullModule.registerQueue(
      {
        name: DIAGNOSTICS_QUEUE,
        defaultJobOptions: DEFAULT_QUEUE_JOB_OPTIONS,
      },
      {
        name: PUBLIC_SCANS_QUEUE,
        defaultJobOptions: DEFAULT_QUEUE_JOB_OPTIONS,
      },
      {
        name: MONITORING_QUEUE,
        defaultJobOptions: DEFAULT_QUEUE_JOB_OPTIONS,
      },
      {
        name: MONITORING_MAINTENANCE_QUEUE,
        defaultJobOptions: DEFAULT_QUEUE_JOB_OPTIONS,
      },
      {
        name: NOTIFICATIONS_QUEUE,
        defaultJobOptions: DEFAULT_QUEUE_JOB_OPTIONS,
      },
      {
        name: DMARC_REPORTS_QUEUE,
        defaultJobOptions: DEFAULT_QUEUE_JOB_OPTIONS,
      },
      {
        name: RETENTION_QUEUE,
        defaultJobOptions: DEFAULT_QUEUE_JOB_OPTIONS,
      },
      {
        name: CLOUDFLARE_QUEUE,
        defaultJobOptions: DEFAULT_QUEUE_JOB_OPTIONS,
      },
      {
        name: DONE_FOR_YOU_QUEUE,
        defaultJobOptions: DEFAULT_QUEUE_JOB_OPTIONS,
      },
    ),
  ],
  providers: [QueueHealthService],
  exports: [BullModule, QueueHealthService],
})
export class QueueModule {}
