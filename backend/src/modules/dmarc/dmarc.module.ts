import { Module } from '@nestjs/common';
import { RateLimitModule } from '../../infrastructure/rate-limit/rate-limit.module';
import { DnsModule } from '../../infrastructure/dns/dns.module';
import { StorageModule } from '../../infrastructure/storage/storage.module';
import { DmarcReportParserService } from './application/dmarc-report-parser.service';
import { DmarcService } from './application/dmarc.service';
import { DmarcAccessService } from './application/dmarc-access.service';
import { DmarcAlertsService } from './application/dmarc-alerts.service';
import { DmarcAnalyticsService } from './application/dmarc-analytics.service';
import { DmarcImportProcessingService } from './application/dmarc-import-processing.service';
import { DmarcIngestService } from './application/dmarc-ingest.service';
import { DmarcJobQueueService } from './application/dmarc-job-queue.service';
import { DmarcReadinessService } from './application/dmarc-readiness.service';
import { DmarcReportLoaderService } from './application/dmarc-report-loader.service';
import { DmarcReprocessService } from './application/dmarc-reprocess.service';
import { DmarcSendersService } from './application/dmarc-senders.service';
import { DmarcSettings } from './application/dmarc-settings';
import { DmarcSetupService } from './application/dmarc-setup.service';
import { DmarcAnalyticsRepository } from './infrastructure/dmarc-analytics.repository';
import { DmarcDomainRepository } from './infrastructure/dmarc-domain.repository';
import { DmarcImportRepository } from './infrastructure/dmarc-import.repository';
import { DmarcReadinessRepository } from './infrastructure/dmarc-readiness.repository';
import { DmarcReportRepository } from './infrastructure/dmarc-report.repository';
import { DmarcReportingAddressRepository } from './infrastructure/dmarc-reporting-address.repository';
import { DmarcSenderRepository } from './infrastructure/dmarc-sender.repository';
import {
  DmarcController,
  DmarcInboundController,
} from './presentation/dmarc.controller';
import { NotificationsModule } from '../notifications/notifications.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { EmailTestingModule } from '../email-testing/email-testing.module';

@Module({
  imports: [
    DnsModule,
    StorageModule,
    WorkspacesModule,
    NotificationsModule,
    RateLimitModule,
    EmailTestingModule,
  ],
  controllers: [DmarcController, DmarcInboundController],
  providers: [
    DmarcDomainRepository,
    DmarcImportRepository,
    DmarcReportRepository,
    DmarcSenderRepository,
    DmarcReadinessRepository,
    DmarcAnalyticsRepository,
    DmarcReportingAddressRepository,
    DmarcReportParserService,
    DmarcSettings,
    DmarcAccessService,
    DmarcJobQueueService,
    DmarcReportLoaderService,
    DmarcAlertsService,
    DmarcReadinessService,
    DmarcSendersService,
    DmarcAnalyticsService,
    DmarcSetupService,
    DmarcIngestService,
    DmarcImportProcessingService,
    DmarcReprocessService,
    DmarcService,
  ],
  exports: [DmarcService, DmarcReportParserService],
})
export class DmarcModule {}
