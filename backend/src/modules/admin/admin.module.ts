import { Module } from '@nestjs/common';
import { RateLimitModule } from '../../infrastructure/rate-limit/rate-limit.module';
import { AuthModule } from '../auth/auth.module';
import { DmarcModule } from '../dmarc/dmarc.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AdminOperationsService } from './application/admin-operations.service';
import { AdminService } from './application/admin.service';
import { AdminOperationsController } from './presentation/admin-operations.controller';
import { AdminController } from './presentation/admin.controller';

@Module({
  imports: [AuthModule, RateLimitModule, DmarcModule, NotificationsModule],
  controllers: [AdminController, AdminOperationsController],
  providers: [AdminService, AdminOperationsService],
})
export class AdminModule {}
