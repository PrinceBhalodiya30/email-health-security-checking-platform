import { Module } from '@nestjs/common';
import { RemediationModule } from '../remediation/remediation.module';
import { ScannerModule } from '../scanner/scanner.module';
import { ScanClaimService } from './application/scan-claim.service';
import { ScansController } from './presentation/scans.controller';
import { WorkspacesModule } from '../workspaces/workspaces.module';

@Module({
  imports: [RemediationModule, ScannerModule, WorkspacesModule],
  controllers: [ScansController],
  providers: [ScanClaimService],
  exports: [ScanClaimService],
})
export class ScansModule {}
