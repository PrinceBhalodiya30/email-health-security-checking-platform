import { Module } from '@nestjs/common';
import { DomainsModule } from '../domains/domains.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrganisationsModule } from '../organisations/organisations.module';
import { DmarcSourceAnalysisService } from './application/dmarc-source-analysis.service';
import { DmarcXmlParserService } from './application/dmarc-xml-parser.service';
import { DmarcService } from './application/dmarc.service';
import { DmarcInboundAdapter } from './infrastructure/dmarc-inbound.adapter';
import { DmarcController } from './presentation/dmarc.controller';

@Module({
  imports: [OrganisationsModule, DomainsModule, NotificationsModule],
  controllers: [DmarcController],
  providers: [
    DmarcXmlParserService,
    DmarcSourceAnalysisService,
    DmarcInboundAdapter,
    DmarcService,
  ],
  exports: [
    DmarcService,
    DmarcXmlParserService,
    DmarcSourceAnalysisService,
    DmarcInboundAdapter,
  ],
})
export class DmarcModule {}
