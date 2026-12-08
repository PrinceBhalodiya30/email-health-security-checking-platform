import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DmarcModule } from '../dmarc/dmarc.module';
import { DomainsModule } from '../domains/domains.module';
import { MonitoringModule } from '../monitoring/monitoring.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { DmarcInboundController } from './presentation/dmarc-inbound.controller';
import { ProtectionController } from './presentation/protection.controller';

@Module({
  imports: [
    AuthModule,
    DomainsModule,
    MonitoringModule,
    DmarcModule,
    NotificationsModule,
  ],
  controllers: [ProtectionController, DmarcInboundController],
})
export class ProtectionModule {}
