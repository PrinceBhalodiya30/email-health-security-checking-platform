import { Module } from '@nestjs/common';
import { DomainsModule } from '../domains/domains.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ScannerModule } from '../scanner/scanner.module';
import { MonitoringChangeDetectorService } from './application/monitoring-change-detector.service';
import { MonitoringService } from './application/monitoring.service';
import { MonitoringController } from './presentation/monitoring.controller';

@Module({
  imports: [
    DomainsModule,
    ScannerModule,
    NotificationsModule,
  ],
  controllers: [MonitoringController],
  providers: [MonitoringChangeDetectorService, MonitoringService],
  exports: [MonitoringService, MonitoringChangeDetectorService],
})
export class MonitoringModule {}
