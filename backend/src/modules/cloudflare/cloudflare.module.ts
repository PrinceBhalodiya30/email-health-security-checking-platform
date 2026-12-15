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
  CloudflareOAuthCallbackController,
} from './presentation/cloudflare.controller';
import { CloudflareAlertsService } from './application/cloudflare-alerts.service';
import {
  CLOUDFLARE_OAUTH,
  FetchCloudflareOAuth,
} from './infrastructure/cloudflare-oauth';

@Module({
  imports: [WorkspacesModule, HostedDnsModule, AuthModule, NotificationsModule],
  controllers: [
    CloudflareConnectionController,
    CloudflareOAuthCallbackController,
    CloudflareFixController,
    DnsFixCustomerController,
    DnsFixAdminController,
  ],
  providers: [
    CloudflareService,
    CloudflareAlertsService,
    DnsFixProposalsService,
    {
      provide: CLOUDFLARE_OAUTH,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const api = (config.get<string>('API_PUBLIC_URL') ?? '').replace(
          /\/+$/,
          '',
        );
        return new FetchCloudflareOAuth({
          clientId: (
            config.get<string>('CLOUDFLARE_OAUTH_CLIENT_ID') ?? ''
          ).trim(),
          clientSecret: (
            config.get<string>('CLOUDFLARE_OAUTH_CLIENT_SECRET') ?? ''
          ).trim(),
          redirectUri:
            (
              config.get<string>('CLOUDFLARE_OAUTH_REDIRECT_URI') ?? ''
            ).trim() || `${api}/api/cloudflare/oauth/callback`,
          authorizeUrl: config.get<string>(
            'CLOUDFLARE_OAUTH_AUTHORIZE_URL',
            'https://dash.cloudflare.com/oauth2/auth',
          ),
          tokenUrl: config.get<string>(
            'CLOUDFLARE_OAUTH_TOKEN_URL',
            'https://dash.cloudflare.com/oauth2/token',
          ),
          scopes: config.get<string>(
            'CLOUDFLARE_OAUTH_SCOPES',
            'zone:read dns_records:read dns_records:edit offline_access',
          ),
        });
      },
    },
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
  exports: [CloudflareService],
})
export class CloudflareModule {}
