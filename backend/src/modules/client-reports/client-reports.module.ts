import { Module } from '@nestjs/common';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { ReportLinksService } from './application/report-links.service';
import {
  DomainReportLinksController,
  PublicReportsController,
} from './presentation/client-reports.controller';

@Module({
  imports: [WorkspacesModule],
  controllers: [DomainReportLinksController, PublicReportsController],
  providers: [ReportLinksService],
  exports: [ReportLinksService],
})
export class ClientReportsModule {}
