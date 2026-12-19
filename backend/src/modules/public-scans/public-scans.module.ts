import { Module } from '@nestjs/common';
import { DomainValidatorService } from '../../common/domain/domain-validator.service';
import { RemediationModule } from '../remediation/remediation.module';
import { ScannerModule } from '../scanner/scanner.module';
import { CreatePublicScanUseCase } from './application/create-public-scan.use-case';
import { GetPublicScanReportUseCase } from './application/get-public-scan-report.use-case';
import { GetPublicScanStatusUseCase } from './application/get-public-scan-status.use-case';
import { RevokePublicScanAccessUseCase } from './application/revoke-public-scan-access.use-case';
import { PUBLIC_SCAN_QUEUE_PORT } from './domain/public-scan-queue.port';
import { PUBLIC_SCAN_REPOSITORY } from './domain/public-scan.repository.port';
import { BullmqPublicScanQueueAdapter } from './infrastructure/bullmq-public-scan-queue.adapter';
import { PrismaPublicScanRepository } from './infrastructure/prisma-public-scan.repository';
import { ScanReportPdfService } from '../scans/application/scan-report-pdf.service';
import { PublicScansController } from './presentation/public-scans.controller';

@Module({
  imports: [RemediationModule, ScannerModule],
  controllers: [PublicScansController],
  providers: [
    DomainValidatorService,
    ScanReportPdfService,
    CreatePublicScanUseCase,
    GetPublicScanStatusUseCase,
    GetPublicScanReportUseCase,
    RevokePublicScanAccessUseCase,
    {
      provide: PUBLIC_SCAN_REPOSITORY,
      useClass: PrismaPublicScanRepository,
    },
    {
      provide: PUBLIC_SCAN_QUEUE_PORT,
      useClass: BullmqPublicScanQueueAdapter,
    },
  ],
  exports: [PUBLIC_SCAN_REPOSITORY, CreatePublicScanUseCase],
})
export class PublicScansModule {}
