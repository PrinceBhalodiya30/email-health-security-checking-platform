import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from '../config/env.validation';
import { AuditModule } from '../common/audit/audit.module';
import { LoggingModule } from '../common/logger/logging.module';
import { DatabaseModule } from '../infrastructure/database/database.module';
import { DnsModule } from '../infrastructure/dns/dns.module';
import { EmailModule } from '../infrastructure/email/email.module';
import { OperationalAlertModule } from '../infrastructure/monitoring/monitoring-infra.module';
import { QueueModule } from '../infrastructure/queue/queue.module';
import { RedisModule } from '../infrastructure/redis/redis.module';
import { SecurityModule } from '../infrastructure/security/security.module';
import { AuthModule } from '../modules/auth/auth.module';
import { DomainsModule } from '../modules/domains/domains.module';
import { MonitoringModule } from '../modules/monitoring/monitoring.module';
import { NotificationsModule } from '../modules/notifications/notifications.module';
import { PUBLIC_SCAN_REPOSITORY } from '../modules/public-scans/domain/public-scan.repository.port';
import { PrismaPublicScanRepository } from '../modules/public-scans/infrastructure/prisma-public-scan.repository';
import { ScannerModule } from '../modules/scanner/scanner.module';
import { DiagnosticsProcessor } from './processors/diagnostics.processor';
import {
  MonitoringMaintenanceProcessor,
  MonitoringProcessor,
} from './processors/monitoring.processor';
import { NotificationsProcessor } from './processors/notifications.processor';
import { PublicScanProcessor } from './processors/public-scan.processor';
import { RecurringJobsScheduler } from './schedulers/recurring-jobs.scheduler';
import { DmarcModule } from '../modules/dmarc/dmarc.module';
import { DmarcReportProcessor } from './processors/dmarc-report.processor';
import { HostedDnsModule } from '../modules/hosted-dns/hosted-dns.module';
import { WorkspacesModule } from '../modules/workspaces/workspaces.module';
import { BillingModule } from '../modules/billing/billing.module';
import { RetentionModule } from '../modules/retention/retention.module';
import { WorkerHeartbeatService } from './worker-heartbeat.service';
import { OpsWatchdogService } from './ops-watchdog.service';
import { RetentionProcessor } from './processors/retention.processor';
import { CloudflareModule } from '../modules/cloudflare/cloudflare.module';
import { CloudflareProcessor } from './processors/cloudflare.processor';
import { DoneForYouJobsModule } from '../modules/done-for-you/done-for-you-jobs.module';
import { DoneForYouProcessor } from './processors/done-for-you.processor';

/**
 * WorkerModule hosts background job processors and schedulers (BullMQ)
 * in a separate process without an HTTP server.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
    DatabaseModule,
    AuditModule,
    LoggingModule.forProcess('worker'),
    RedisModule,
    OperationalAlertModule,
    QueueModule,
    EmailModule,
    DnsModule,
    SecurityModule,
    ScannerModule,
    AuthModule,
    DomainsModule,
    NotificationsModule,
    MonitoringModule,
    DmarcModule,
    WorkspacesModule,
    BillingModule,
    HostedDnsModule,
    RetentionModule,
    CloudflareModule,
    DoneForYouJobsModule,
  ],
  providers: [
    {
      provide: PUBLIC_SCAN_REPOSITORY,
      useClass: PrismaPublicScanRepository,
    },
    DiagnosticsProcessor,
    PublicScanProcessor,
    MonitoringProcessor,
    MonitoringMaintenanceProcessor,
    NotificationsProcessor,
    RecurringJobsScheduler,
    DmarcReportProcessor,
    RetentionProcessor,
    CloudflareProcessor,
    DoneForYouProcessor,
    OpsWatchdogService,
    WorkerHeartbeatService,
  ],
})
export class WorkerModule {}
