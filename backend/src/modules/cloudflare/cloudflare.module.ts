import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { DnsFixProposalsService } from './application/dns-fix-proposals.service';
import {
  DnsFixAdminController,
  DnsFixCustomerController,
} from './presentation/dns-fix-proposals.controller';
import { HostedDnsModule } from '../hosted-dns/hosted-dns.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { CloudflareService } from './application/cloudflare.service';
import {
  CLOUDFLARE_API,
  FetchCloudflareApi,
} from './infrastructure/cloudflare-api';
import {
  CloudflareConnectionController,
  CloudflareFixController,
} from './presentation/cloudflare.controller';

@Module({
  imports: [WorkspacesModule, HostedDnsModule, AuthModule, NotificationsModule],
  controllers: [
    CloudflareConnectionController,
    CloudflareFixController,
    DnsFixCustomerController,
    DnsFixAdminController,
  ],
  providers: [
    CloudflareService,
    DnsFixProposalsService,
    {
      provide: CLOUDFLARE_API,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new FetchCloudflareApi(
          config.get<string>(
            'CLOUDFLARE_API_BASE',
            'https://api.cloudflare.com/client/v4',
          ),
        ),
    },
  ],
})
export class CloudflareModule {}
