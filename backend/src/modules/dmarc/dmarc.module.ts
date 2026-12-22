import { Module } from '@nestjs/common';
import { RateLimitModule } from '../../infrastructure/rate-limit/rate-limit.module';
import { DnsModule } from '../../infrastructure/dns/dns.module';
import { StorageModule } from '../../infrastructure/storage/storage.module';
import { DmarcReportParserService } from './application/dmarc-report-parser.service';
import { DmarcService } from './application/dmarc.service';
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
  providers: [DmarcReportParserService, DmarcService],
  exports: [DmarcService, DmarcReportParserService],
})
export class DmarcModule {}
