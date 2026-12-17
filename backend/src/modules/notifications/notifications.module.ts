import { Module } from '@nestjs/common';
import { NotificationsService } from './application/notifications.service';
import { WeeklySummaryService } from './application/weekly-summary.service';
import { WebhookChannelService } from './application/webhook-channel.service';
import { WorkspaceAlertsService } from './application/workspace-alerts.service';
import { NotificationsController } from './presentation/notifications.controller';

@Module({
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    WebhookChannelService,
    WeeklySummaryService,
    WorkspaceAlertsService,
  ],
  exports: [
    NotificationsService,
    WebhookChannelService,
    WeeklySummaryService,
    WorkspaceAlertsService,
  ],
})
export class NotificationsModule {}
