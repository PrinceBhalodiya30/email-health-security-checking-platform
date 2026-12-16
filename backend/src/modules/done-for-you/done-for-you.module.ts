import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DoneForYouOrdersService } from './application/done-for-you-orders.service';
import { DoneForYouStaffService } from './application/done-for-you-staff.service';
import { DoneForYouAdminController } from './presentation/done-for-you-admin.controller';
import { DoneForYouController } from './presentation/done-for-you.controller';

/**
 * Done for You: one-time paid service per domain, independent of Protect.
 * API process only (the BullMQ worker neither imports nor exposes it).
 */
@Module({
  imports: [AuthModule],
  controllers: [DoneForYouController, DoneForYouAdminController],
  providers: [DoneForYouOrdersService, DoneForYouStaffService],
  exports: [DoneForYouOrdersService],
})
export class DoneForYouModule {}
