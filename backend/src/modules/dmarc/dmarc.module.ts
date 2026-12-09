import { Module } from '@nestjs/common';
import { DnsModule } from '../../infrastructure/dns/dns.module';
import { StorageModule } from '../../infrastructure/storage/storage.module';
import { DmarcReportParserService } from './application/dmarc-report-parser.service';
import { DmarcService } from './application/dmarc.service';
import { DmarcController } from './presentation/dmarc.controller';

@Module({
  imports: [DnsModule, StorageModule],
  controllers: [DmarcController],
  providers: [DmarcReportParserService, DmarcService],
  exports: [DmarcService, DmarcReportParserService],
})
export class DmarcModule {}
