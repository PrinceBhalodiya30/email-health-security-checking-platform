import { Module } from '@nestjs/common';
import { NotificationsService } from './application/notifications.service';
import { WeeklySummaryService } from './application/weekly-summary.service';
import { WorkspaceAlertsService } from './application/workspace-alerts.service';
import { NotificationsController } from './presentation/notifications.controller';

@Module({
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    WeeklySummaryService,
    WorkspaceAlertsService,
  ],
  exports: [NotificationsService, WeeklySummaryService, WorkspaceAlertsService],
})
export class NotificationsModule {}
