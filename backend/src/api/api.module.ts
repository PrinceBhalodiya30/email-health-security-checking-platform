import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { AllExceptionsFilter } from '../common/filters/all-exceptions.filter';
import { validateEnv } from '../config/env.validation';
import { HealthModule } from '../health/health.module';
import { AuditModule } from '../common/audit/audit.module';
import { LoggingModule } from '../common/logger/logging.module';
import { DatabaseModule } from '../infrastructure/database/database.module';
import { DnsModule } from '../infrastructure/dns/dns.module';
import { EmailModule } from '../infrastructure/email/email.module';
import { OperationalAlertModule } from '../infrastructure/monitoring/monitoring-infra.module';
import { QueueModule } from '../infrastructure/queue/queue.module';
import { RateLimitModule } from '../infrastructure/rate-limit/rate-limit.module';
import { RedisModule } from '../infrastructure/redis/redis.module';
import { SecurityModule } from '../infrastructure/security/security.module';
import { AdminModule } from '../modules/admin/admin.module';
import { AuthModule } from '../modules/auth/auth.module';
import { DiagnosticsExampleModule } from '../modules/diagnostics-example/diagnostics-example.module';
import { DomainsModule } from '../modules/domains/domains.module';
import { MonitoringModule } from '../modules/monitoring/monitoring.module';
import { NotificationsModule } from '../modules/notifications/notifications.module';
import { ProtectionModule } from '../modules/protection/protection.module';
import { PublicScansModule } from '../modules/public-scans/public-scans.module';
import { RemediationModule } from '../modules/remediation/remediation.module';
import { ScansModule } from '../modules/scans/scans.module';
import { UsersModule } from '../modules/users/users.module';
import { DmarcModule } from '../modules/dmarc/dmarc.module';
import { ClientReportsModule } from '../modules/client-reports/client-reports.module';
import { HostedDnsModule } from '../modules/hosted-dns/hosted-dns.module';
import { CloudflareModule } from '../modules/cloudflare/cloudflare.module';
import { WorkspacesModule } from '../modules/workspaces/workspaces.module';
import { DoneForYouModule } from '../modules/done-for-you/done-for-you.module';
import { BillingModule } from '../modules/billing/billing.module';
import { BillingApiModule } from '../modules/billing/billing-api.module';
import { TrustBadgeModule } from '../modules/trust-badge/trust-badge.module';
import { EmailTestingModule } from '../modules/email-testing/email-testing.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    DatabaseModule,
    AuditModule,
    LoggingModule.forProcess('api'),
    RedisModule,
    OperationalAlertModule,
    QueueModule,
    EmailModule,
    DnsModule,
    SecurityModule,
    RateLimitModule,
    HealthModule,
    AuthModule,
    AdminModule,
    UsersModule,
    DomainsModule,
    MonitoringModule,
    NotificationsModule,
    ProtectionModule,
    ScansModule,
    RemediationModule,
    DiagnosticsExampleModule,
    PublicScansModule,
    DmarcModule,
    WorkspacesModule,
    BillingModule,
    BillingApiModule,
    DoneForYouModule,
    TrustBadgeModule,
    EmailTestingModule,
    ClientReportsModule,
    HostedDnsModule,
    CloudflareModule,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
  ],
})
export class ApiModule {}
