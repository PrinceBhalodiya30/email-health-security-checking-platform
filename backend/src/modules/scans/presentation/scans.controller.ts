import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { PublicScanReportView } from '../../public-scans/domain/public-scan.entity';
import {
  ClaimScanResult,
  ScanClaimService,
} from '../application/scan-claim.service';
import {
  ClaimScanDto,
  CompareScansQueryDto,
  LinkScanDomainDto,
  ListScanHistoryQueryDto,
} from './dto/scans.dto';

@ApiTags('scans')
@Controller('scans')
@UseGuards(AuthGuard, CsrfGuard)
export class ScansController {
  constructor(private readonly scanClaimService: ScanClaimService) {}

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
