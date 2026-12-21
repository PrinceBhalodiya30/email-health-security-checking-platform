import { Module } from '@nestjs/common';
import { RateLimitModule } from '../../infrastructure/rate-limit/rate-limit.module';
import { AuthModule } from '../auth/auth.module';
import { BillingApiModule } from '../billing/billing-api.module';
import { DmarcModule } from '../dmarc/dmarc.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AdminBillingService } from './application/admin-billing.service';
import { AdminOperationsService } from './application/admin-operations.service';
import { AdminService } from './application/admin.service';
import { AdminBillingController } from './presentation/admin-billing.controller';
import { AdminOperationsController } from './presentation/admin-operations.controller';
import { AdminController } from './presentation/admin.controller';

@Module({
  imports: [
    AuthModule,
    RateLimitModule,
    DmarcModule,
    NotificationsModule,
    BillingApiModule,
  ],
  controllers: [
    AdminController,
    AdminOperationsController,
    AdminBillingController,
  ],
  providers: [AdminService, AdminOperationsService, AdminBillingService],
})
export class AdminModule {}
