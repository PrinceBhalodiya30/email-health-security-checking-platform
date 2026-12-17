import { Module } from '@nestjs/common';
import { ScannerModule } from '../scanner/scanner.module';
import { DoneForYouBackgroundService } from './application/done-for-you-background.service';
import { DoneForYouJobsService } from './application/done-for-you-jobs.service';
import { OrderMetadataWriter } from './application/order-metadata.writer';

/**
 * Done for You background work. Shared code only: it registers no BullMQ processor and no HTTP
 * endpoint. The API imports it to enqueue jobs; the worker imports it and hosts the processor.
 */
@Module({
  imports: [ScannerModule],
  providers: [
    OrderMetadataWriter,
    DoneForYouJobsService,
    DoneForYouBackgroundService,
  ],
  exports: [DoneForYouJobsService, DoneForYouBackgroundService],
})
export class DoneForYouJobsModule {}
