import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Optional,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import {
  CreatePublicScanResult,
  CreatePublicScanUseCase,
} from '../../public-scans/application/create-public-scan.use-case';
import { PublicScanReportView } from '../../public-scans/domain/public-scan.entity';
import {
  PublicScanQueueError,
  PublicScanRateLimitError,
} from '../../public-scans/domain/public-scan.errors';
import { CreatePublicScanDto } from '../../public-scans/presentation/dto/create-public-scan.dto';
import { InvalidDomainError } from '../../../common/domain/domain-validator.service';
import {
  CheckDkimSelectorDto,
  RecheckCheckDto,
} from '../../public-scans/presentation/dto/recheck-scan.dto';
import { ScanRecheckService } from '../../scanner/application/scan-recheck.service';
import { ScanReportPdfService } from '../application/scan-report-pdf.service';
import { ShareLinkService } from '../application/share-link.service';
import {
  ClaimScanResult,
  ScanClaimService,
} from '../application/scan-claim.service';
import {
  ClaimScanDto,
  CreateShareLinkDto,
  CompareScansQueryDto,
  LinkScanDomainDto,
  ListScanHistoryQueryDto,
} from './dto/scans.dto';
import { enforcePdfRateLimit, sendPdf } from './pdf-response';

@ApiTags('scans')
@Controller('scans')
@UseGuards(AuthGuard, CsrfGuard)
export class ScansController {
  constructor(
    private readonly scanClaimService: ScanClaimService,
    private readonly createPublicScanUseCase: CreatePublicScanUseCase,
    @Optional()
    private readonly scanRecheckService?: ScanRecheckService,
    @Optional()
    private readonly shareLinkService?: ShareLinkService,
    @Optional()
    private readonly pdfService?: ScanReportPdfService,
    @Optional()
    private readonly rateLimit?: RateLimitService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary:
      'Queue a scan as a signed-in user (per-user quota, no CAPTCHA). Returns the same capability token as the public route so the existing status/report flow and claim work unchanged.',
  })
  async createAuthenticatedScan(
    @Body() dto: CreatePublicScanDto,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CreatePublicScanResult> {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    try {
      return await this.createPublicScanUseCase.execute({
        domain: dto.domain,
        clientIp,
        authenticatedUserId: ctx.userId,
      });
    } catch (error) {
      if (error instanceof InvalidDomainError) {
        throw new BadRequestException(error.message);
      }
      if (error instanceof PublicScanRateLimitError) {
        if (error.retryAfterSeconds > 0) {
          res.setHeader('Retry-After', String(error.retryAfterSeconds));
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

  @Post(':scanId/claim')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Claim an anonymous public scan into the current user account',
  })
  async claimScan(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @Body() dto: ClaimScanDto,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ): Promise<ClaimScanResult> {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';

    return this.scanClaimService.claimAnonymousScan({
      scanId,
      capabilityToken: dto.capabilityToken,
      userId: ctx.userId,
      clientIp,
    });
  }

  @Get()
  @ApiOperation({
    summary: 'List authenticated scan history for the current user',
  })
  async listScanHistory(
    @Query() query: ListScanHistoryQueryDto,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.scanClaimService.listUserScans(ctx.userId, query);
  }

  @Get('compare')
  @ApiOperation({
    summary: 'Compare two claimed scans for the same domain',
  })
  async compareScans(
    @Query() query: CompareScansQueryDto,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.scanClaimService.compareUserScans(
      query.baselineScanId,
      query.targetScanId,
      ctx.userId,
    );
  }

  @Get(':scanId/report')
  @ApiOperation({ summary: 'Get authenticated report for a claimed scan' })
  async getClaimedReport(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ): Promise<PublicScanReportView> {
    return this.scanClaimService.getAuthenticatedScanReport(scanId, ctx.userId);
  }

  @Get(':scanId/report.pdf')
  @ApiOperation({ summary: 'Download the report for a claimed scan as a PDF' })
  async downloadClaimedReportPdf(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (!this.pdfService) {
      throw new ServiceUnavailableException('PDF reports unavailable.');
    }
    await enforcePdfRateLimit(this.rateLimit, `user:${ctx.userId}`);
    // Same workspace 'view' access as the JSON report (404/403 otherwise).
    const report = await this.scanClaimService.getAuthenticatedScanReport(
      scanId,
      ctx.userId,
      'view',
    );
    if (report.status === 'QUEUED' || report.status === 'RUNNING') {
      throw new ConflictException(
        'The report is not ready until the scan finishes.',
      );
    }
    const buffer = await this.pdfService.render(report);
    return sendPdf(res, buffer, this.pdfService.buildFileName(report.domain));
  }

  @Post(':scanId/share-links')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a read-only report link that expires in up to 30 days',
  })
  async createShareLink(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @Body() dto: CreateShareLinkDto,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    if (!this.shareLinkService) {
      throw new ServiceUnavailableException('Share links unavailable.');
    }
    return this.shareLinkService.createShareLink(
      scanId,
      ctx.userId,
      dto.expiresInDays,
    );
  }

  @Delete(':scanId/share-links')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Revoke every share link issued so far for this report',
  })
  async revokeShareLinks(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    if (!this.shareLinkService) {
      throw new ServiceUnavailableException('Share links unavailable.');
    }
    await this.shareLinkService.revokeShareLinks(scanId, ctx.userId);
    return { revoked: true };
  }

  @Get(':scanId/recheck-results')
  @ApiOperation({
    summary: 'List persisted check recheck results for a claimed scan',
  })
  async getRecheckResults(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    if (!this.scanRecheckService) {
      throw new ServiceUnavailableException('Recheck service unavailable.');
    }
    await this.scanClaimService.getAuthenticatedScanReport(scanId, ctx.userId);
    return this.scanRecheckService.getResults(scanId);
  }

  @Post(':scanId/dkim-selector')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Check a custom DKIM selector for a claimed scan' })
  async checkCustomDkimSelector(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: CheckDkimSelectorDto,
  ) {
    if (!this.scanRecheckService) {
      throw new ServiceUnavailableException('Recheck service unavailable.');
    }
    const report = await this.scanClaimService.getAuthenticatedScanReport(
      scanId,
      ctx.userId,
      'operate',
    );
    return this.scanRecheckService.checkCustomDkimSelector(
      scanId,
      report.domain,
      dto.selector,
      ctx.userId,
      {
        rulesVersion: report.rulesVersion ?? 'v1.1.1',
        previousScoreTotal: report.scores.total,
        previousChecks: report.checks.map((c) => ({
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
  }

  @Post(':scanId/recheck-check')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Re-run a single DNS check for a claimed scan and compare with previous result',
  })
  async recheckCheck(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: RecheckCheckDto,
  ) {
    if (!this.scanRecheckService) {
      throw new ServiceUnavailableException('Recheck service unavailable.');
    }
    const report = await this.scanClaimService.getAuthenticatedScanReport(
      scanId,
      ctx.userId,
      'operate',
    );
    return this.scanRecheckService.recheckSingleCheck({
      scanId: report.scanId,
      domain: report.domain,
      checkType: dto.checkType,
      rulesVersion: report.rulesVersion ?? 'v1.1.1',
      previousScoreTotal: report.scores.total,
      actorUserId: ctx.userId,
      previousChecks: report.checks.map((c) => ({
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
  }

  @Post(':scanId/link-domain')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Explicitly link a claimed scan to a managed domain',
  })
  async linkDomain(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @Body() dto: LinkScanDomainDto,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.scanClaimService.linkScanToManagedDomain(
      scanId,
      dto.domainId,
      ctx.userId,
    );
  }

  @Delete(':scanId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Delete a non-monitoring scan from user scan history',
  })
  async deleteScan(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.scanClaimService.deleteUserScan(scanId, ctx.userId);
  }
}
