import { Module } from '@nestjs/common';
import { RemediationModule } from '../remediation/remediation.module';
import { ScannerModule } from '../scanner/scanner.module';
import { ScanClaimService } from './application/scan-claim.service';
import { ScanReportPdfService } from './application/scan-report-pdf.service';
import { ShareLinkService } from './application/share-link.service';
import { SharedReportsController } from './presentation/shared-reports.controller';
import { ScansController } from './presentation/scans.controller';
import { WorkspacesModule } from '../workspaces/workspaces.module';

@Module({
  imports: [RemediationModule, ScannerModule, WorkspacesModule],
  controllers: [ScansController, SharedReportsController],
  providers: [ScanClaimService, ShareLinkService, ScanReportPdfService],
  exports: [ScanClaimService, ShareLinkService, ScanReportPdfService],
})
export class ScansModule {}
