import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DomainsModule } from '../domains/domains.module';
import { MonitoringModule } from '../monitoring/monitoring.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ProtectionController } from './presentation/protection.controller';

@Module({
  imports: [
    AuthModule,
    DomainsModule,
    MonitoringModule,
    NotificationsModule,
  ],
  controllers: [ProtectionController],
})
export class ProtectionModule {}
