import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Request, Response } from 'express';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { ScanReportPdfService } from '../../scans/application/scan-report-pdf.service';
import {
  enforcePdfRateLimit,
  sendPdf,
} from '../../scans/presentation/pdf-response';
import { InvalidDomainError } from '../../../common/domain/domain-validator.service';
import {
  CreatePublicScanResult,
  CreatePublicScanUseCase,
} from '../application/create-public-scan.use-case';
import { GetPublicScanReportUseCase } from '../application/get-public-scan-report.use-case';
import {
  GetPublicScanStatusUseCase,
  PublicScanStatusView,
} from '../application/get-public-scan-status.use-case';
import { RevokePublicScanAccessUseCase } from '../application/revoke-public-scan-access.use-case';
import { PublicScanReportView } from '../domain/public-scan.entity';
import {
  CaptchaChallengeRequiredError,
  PublicScanQueueError,
  PublicScanRateLimitError,
  ScanAccessDeniedError,
  ScanReportNotReadyError,
} from '../domain/public-scan.errors';
import { Inject, Optional } from '@nestjs/common';
import { assertValidPublicScanAccess } from '../../public-scans/domain/public-scan.entity';
import { ScanRecheckService } from '../../scanner/application/scan-recheck.service';
import {
  PUBLIC_SCAN_REPOSITORY,
  PublicScanRepositoryPort,
} from '../../public-scans/domain/public-scan.repository.port';
import { CreatePublicScanDto } from './dto/create-public-scan.dto';
import { CheckDkimSelectorDto, RecheckCheckDto } from './dto/recheck-scan.dto';

@ApiTags('public-scans')
@Controller('public/scans')
export class PublicScansController {
  constructor(
    private readonly createPublicScanUseCase: CreatePublicScanUseCase,
    private readonly getPublicScanStatusUseCase: GetPublicScanStatusUseCase,
    private readonly getPublicScanReportUseCase: GetPublicScanReportUseCase,
    private readonly revokePublicScanAccessUseCase: RevokePublicScanAccessUseCase,
    @Optional()
    @Inject(PUBLIC_SCAN_REPOSITORY)
    private readonly publicScanRepository?: PublicScanRepositoryPort,
    @Optional()
    private readonly scanRecheckService?: ScanRecheckService,
    @Optional()
    private readonly pdfService?: ScanReportPdfService,
    @Optional()
    private readonly rateLimit?: RateLimitService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Submit an anonymous public domain scan' })
  @ApiAcceptedResponse({
    description:
      'Scan created and queued. Retain accessToken securely to poll status and read the report.',
  })
  async createScan(
    @Body() dto: CreatePublicScanDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response?: Response,
  ): Promise<CreatePublicScanResult> {
    const clientIp = request.ip || request.socket.remoteAddress || 'unknown';

    try {
      return await this.createPublicScanUseCase.execute({
        domain: dto.domain,
        clientIp,
        captchaToken: dto.captchaToken,
      });
    } catch (error) {
      if (error instanceof InvalidDomainError) {
        throw new BadRequestException(error.message);
      }
      if (error instanceof CaptchaChallengeRequiredError) {
        throw new BadRequestException(error.message);
      }
      if (error instanceof PublicScanRateLimitError) {
        if (error.retryAfterSeconds > 0) {
          response?.setHeader('Retry-After', String(error.retryAfterSeconds));
        }
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            error: 'Too Many Requests',
            message: error.message,
            retryAfterSeconds: error.retryAfterSeconds,
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      if (error instanceof PublicScanQueueError) {
        throw new ServiceUnavailableException(error.message);
      }
      throw error;
    }
  }

  @Get(':scanId')
  @ApiOperation({ summary: 'Get anonymous public scan status' })
  @ApiHeader({
    name: 'x-scan-token',
    required: true,
    description: 'Capability token returned when creating the public scan',
  })
  @ApiOkResponse({ description: 'Public-safe scan status' })
  async getScanStatus(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @Headers('x-scan-token') scanToken: string | undefined,
  ): Promise<PublicScanStatusView> {
    try {
      return await this.getPublicScanStatusUseCase.execute(scanId, scanToken);
    } catch (error) {
      if (error instanceof ScanAccessDeniedError) {
        throw new ForbiddenException(error.message);
      }
      throw error;
    }
  }

  @Get(':scanId/report')
  @ApiOperation({ summary: 'Get basic public scan report once completed' })
  @ApiHeader({
    name: 'x-scan-token',
    required: true,
    description: 'Capability token returned when creating the public scan',
  })
  @ApiOkResponse({ description: 'Basic public scan report' })
  async getScanReport(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @Headers('x-scan-token') scanToken: string | undefined,
  ): Promise<PublicScanReportView> {
    try {
      return await this.getPublicScanReportUseCase.execute(scanId, scanToken);
    } catch (error) {
      if (error instanceof ScanAccessDeniedError) {
        throw new ForbiddenException(error.message);
      }
      if (error instanceof ScanReportNotReadyError) {
        throw new ConflictException(error.message);
      }
      throw error;
    }
  }

  @Get(':scanId/report.pdf')
  @ApiOperation({ summary: 'Download the public scan report as a PDF' })
  @ApiHeader({
    name: 'x-scan-token',
    required: true,
    description: 'Capability token returned when creating the public scan',
  })
  async getScanReportPdf(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @Headers('x-scan-token') scanToken: string | undefined,
    @Req() request: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (!this.pdfService) {
      throw new ServiceUnavailableException('PDF reports unavailable.');
    }
    const ip = request.ip || request.socket.remoteAddress || 'unknown';
    await enforcePdfRateLimit(this.rateLimit, `public:${ip}`);
    const report = await this.getScanReport(scanId, scanToken);
    const buffer = await this.pdfService.render(report);
    return sendPdf(res, buffer, this.pdfService.buildFileName(report.domain));
  }

  @Get(':scanId/recheck-results')
  @ApiOperation({
    summary: 'List persisted check recheck results for a public scan',
  })
  @ApiHeader({
    name: 'x-scan-token',
    required: true,
    description: 'Capability token returned when creating the public scan',
  })
  async getRecheckResults(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @Headers('x-scan-token') scanToken: string | undefined,
  ) {
    if (!this.publicScanRepository || !this.scanRecheckService) {
      throw new ServiceUnavailableException('Recheck service unavailable.');
    }
    try {
      const record = await this.publicScanRepository.findWithReportById(scanId);
      assertValidPublicScanAccess(record ? record.scan : null, scanToken);
      return this.scanRecheckService.getResults(scanId);
    } catch (error) {
      if (error instanceof ScanAccessDeniedError) {
        throw new ForbiddenException(error.message);
      }
      throw error;
    }
  }

  @Post(':scanId/dkim-selector')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Check a custom DKIM selector for a public scan' })
  @ApiHeader({
    name: 'x-scan-token',
    required: true,
    description: 'Capability token returned when creating the public scan',
  })
  async checkCustomDkimSelector(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @Headers('x-scan-token') scanToken: string | undefined,
    @Body() dto: CheckDkimSelectorDto,
  ) {
    if (!this.publicScanRepository || !this.scanRecheckService) {
      throw new ServiceUnavailableException('Recheck service unavailable.');
    }
    try {
      const record = await this.publicScanRepository.findWithReportById(scanId);
      const verified = assertValidPublicScanAccess(
        record ? record.scan : null,
        scanToken,
      );
      return await this.scanRecheckService.checkCustomDkimSelector(
        scanId,
        verified.normalizedDomain,
        dto.selector,
        null,
        {
          rulesVersion: verified.rulesVersion ?? 'v1.1.1',
          previousScoreTotal: verified.scoreTotal,
          previousChecks: (record?.checks ?? []).map((c) => ({
            checkType: c.checkType,
            category: c.category,
            status: c.status,
            observedValue: c.observedValue,
            expectedCondition: c.expectedCondition,
            recommendationCode: c.recommendationCode,
            errorReason: c.errorReason,
            evidenceSummary: c.evidenceSummary,
          })),
        },
      );
    } catch (error) {
      if (error instanceof ScanAccessDeniedError) {
        throw new ForbiddenException(error.message);
      }
      throw error;
    }
  }

  @Post(':scanId/recheck-check')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Re-run a single DNS check for a public scan and compare with previous result',
  })
  @ApiHeader({
    name: 'x-scan-token',
    required: true,
    description: 'Capability token returned when creating the public scan',
  })
  async recheckCheck(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @Headers('x-scan-token') scanToken: string | undefined,
    @Body() dto: RecheckCheckDto,
  ) {
    if (!this.publicScanRepository || !this.scanRecheckService) {
      throw new ServiceUnavailableException('Recheck service unavailable.');
    }
    try {
      const record = await this.publicScanRepository.findWithReportById(scanId);
      const verified = assertValidPublicScanAccess(
        record ? record.scan : null,
        scanToken,
      );
      if (verified.status === 'QUEUED' || verified.status === 'RUNNING') {
        throw new ConflictException(
          'Scan is still running; wait for completion before rechecking.',
        );
      }
      return await this.scanRecheckService.recheckSingleCheck({
        scanId: verified.id,
        domain: verified.normalizedDomain,
        checkType: dto.checkType,
        rulesVersion: verified.rulesVersion ?? 'v1.1.1',
        previousScoreTotal: verified.scoreTotal,
        actorUserId: null,
        previousChecks: (record?.checks ?? []).map((c) => ({
          checkType: c.checkType,
          category: c.category,
          status: c.status,
          observedValue: c.observedValue,
          expectedCondition: c.expectedCondition,
          recommendationCode: c.recommendationCode,
          errorReason: c.errorReason,
          evidenceSummary: c.evidenceSummary,
        })),
      });
    } catch (error) {
      if (error instanceof ScanAccessDeniedError) {
        throw new ForbiddenException(error.message);
      }
      throw error;
    }
  }

  @Post(':scanId/revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke capability token for a public scan report' })
  @ApiHeader({
    name: 'x-scan-token',
    required: true,
    description: 'Capability token returned when creating the public scan',
  })
  @ApiOkResponse({ description: 'Public scan capability token revoked' })
  async revokeScanAccess(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @Headers('x-scan-token') scanToken: string | undefined,
  ): Promise<{ revoked: true }> {
    try {
      return await this.revokePublicScanAccessUseCase.execute(
        scanId,
        scanToken,
      );
    } catch (error) {
      if (error instanceof ScanAccessDeniedError) {
        throw new ForbiddenException(error.message);
      }
      throw error;
    }
  }
}
