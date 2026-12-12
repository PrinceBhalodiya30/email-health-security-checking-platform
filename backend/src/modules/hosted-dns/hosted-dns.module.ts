import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { HostedConnectionService } from './application/hosted-connection.service';
import { HostedDnsService } from './application/hosted-dns.service';
import { HostedDnsController } from './presentation/hosted-dns.controller';

@Module({
  imports: [WorkspacesModule, NotificationsModule],
  controllers: [HostedDnsController],
  providers: [HostedDnsService, HostedConnectionService],
  exports: [HostedDnsService, HostedConnectionService],
})
export class HostedDnsModule {}
