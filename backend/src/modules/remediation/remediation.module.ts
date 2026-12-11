import { Module } from '@nestjs/common';
import { StorageModule } from '../../infrastructure/storage/storage.module';
import { ScannerModule } from '../scanner/scanner.module';
import { BasicRecommendationEngine } from './application/basic-recommendation.engine';
import { FixPackGeneratorService } from './application/fix-pack-generator.service';
import { FixPlanService } from './application/fix-plan.service';
import { FixWizardGeneratorService } from './application/fix-wizard-generator.service';
import { ReportHistoryService } from './application/report-history.service';
import { FixWizardController } from './presentation/fix-wizard.controller';

@Module({
  imports: [StorageModule, ScannerModule],
  controllers: [FixWizardController],
  providers: [
    BasicRecommendationEngine,
    FixWizardGeneratorService,
    FixPackGeneratorService,
    ReportHistoryService,
    FixPlanService,
  ],
  exports: [
    BasicRecommendationEngine,
    FixWizardGeneratorService,
    FixPackGeneratorService,
    ReportHistoryService,
    FixPlanService,
  ],
})
export class RemediationModule {}
