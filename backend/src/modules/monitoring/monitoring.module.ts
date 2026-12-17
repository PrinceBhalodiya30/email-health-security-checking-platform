import { Module } from '@nestjs/common';
import { DomainsModule } from '../domains/domains.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ScannerModule } from '../scanner/scanner.module';
import { MonitoringChangeDetectorService } from './application/monitoring-change-detector.service';
import { LookalikeMonitorService } from './application/lookalike-monitor.service';
import { MonitoringService } from './application/monitoring.service';
import {
  MonitoringController,
  WorkspaceMonitoringController,
} from './presentation/monitoring.controller';
import { WorkspacesModule } from '../workspaces/workspaces.module';

@Module({
  imports: [
    DomainsModule,
    ScannerModule,
    NotificationsModule,
    WorkspacesModule,
  ],
  controllers: [MonitoringController, WorkspaceMonitoringController],
  providers: [
    MonitoringChangeDetectorService,
    MonitoringService,
    LookalikeMonitorService,
  ],
  exports: [
    MonitoringService,
    MonitoringChangeDetectorService,
    LookalikeMonitorService,
  ],
})
export class MonitoringModule {}
