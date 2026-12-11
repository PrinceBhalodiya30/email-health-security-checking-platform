import { Module } from '@nestjs/common';
import { NotificationsService } from './application/notifications.service';
import { WebhookChannelService } from './application/webhook-channel.service';
import { NotificationsController } from './presentation/notifications.controller';

@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, WebhookChannelService],
  exports: [NotificationsService, WebhookChannelService],
})
export class NotificationsModule {}
