import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DoneForYouJobsModule } from './done-for-you-jobs.module';
import { DoneForYouOrdersService } from './application/done-for-you-orders.service';
import { DoneForYouHandoverPdfService } from './application/done-for-you-handover-pdf.service';
import { OrderMetadataWriter } from './application/order-metadata.writer';
import { DoneForYouStaffService } from './application/done-for-you-staff.service';
import { DoneForYouAdminController } from './presentation/done-for-you-admin.controller';
import { DoneForYouController } from './presentation/done-for-you.controller';

/**
 * Done for You: one-time paid service per domain, independent of Protect.
 * API process only: controllers live here. Background work is in DoneForYouJobsModule, which the
 * API uses to enqueue and the worker uses to execute.
 */
@Module({
  imports: [AuthModule, DoneForYouJobsModule],
  controllers: [DoneForYouController, DoneForYouAdminController],
  providers: [
    DoneForYouOrdersService,
    OrderMetadataWriter,
    DoneForYouStaffService,
    DoneForYouHandoverPdfService,
  ],
  exports: [DoneForYouOrdersService],
})
export class DoneForYouModule {}
