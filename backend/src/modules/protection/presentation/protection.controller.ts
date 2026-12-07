import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { InvalidDomainError } from '../../../common/domain/domain-validator.service';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { DmarcService } from '../../dmarc/application/dmarc.service';
import { DomainVerificationService } from '../../domains/application/domain-verification.service';
import { DomainsService } from '../../domains/application/domains.service';
import { AddDomainDto } from '../../domains/presentation/dto/domains.dto';
import { MonitoringService } from '../../monitoring/application/monitoring.service';
import { NotificationsService } from '../../notifications/application/notifications.service';
import {
  ListAlertsQueryDto,
  UpdateNotificationPreferencesDto,
} from '../../notifications/presentation/dto/notifications.dto';
import { ProtectionContextService } from '../application/protection-context.service';

@ApiTags('protection')
@Controller('protection')
@UseGuards(AuthGuard, CsrfGuard)
export class ProtectionController {
  constructor(
    private readonly contextService: ProtectionContextService,
    private readonly domainsService: DomainsService,
    private readonly verificationService: DomainVerificationService,
    private readonly monitoringService: MonitoringService,
    private readonly dmarcService: DmarcService,
    private readonly notificationsService: NotificationsService,
  ) {}

  // ---- Domain Management ----

  @Post('domains')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Add a domain for ownership verification & protection',
  })
  async addDomain(
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: AddDomainDto,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx, [
      'OWNER',
      'ADMIN',
      'MEMBER',
    ]);
    try {
      return await this.domainsService.addDomain({
        organisationId: orgId,
        userId: ctx.userId,
        rawDomain: dto.domain,
        dnsProvider: dto.dnsProvider,
        mailProvider: dto.mailProvider,
      });
    } catch (error) {
      if (error instanceof InvalidDomainError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  @Get('domains')
  @ApiOperation({ summary: 'List protected domains in active organisation' })
  async listDomains(
    @CurrentUser() ctx: AuthenticatedContext,
    @Query() query: PaginationQueryDto,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx);
    return this.domainsService.listDomains(orgId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Get('domains/:domainId')
  @ApiOperation({ summary: 'Get protected domain details' })
  async getDomain(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx);
    return this.domainsService.getDomain(domainId, orgId);
  }

  @Delete('domains/:domainId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove a protected domain' })
  async removeDomain(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx, [
      'OWNER',
      'ADMIN',
    ]);
    return this.domainsService.removeDomain(domainId, orgId, ctx.userId);
  }

  // ---- Domain Verification ----

  @Get('domains/:domainId/verification')
  @ApiOperation({ summary: 'Get DNS TXT ownership verification status' })
  async getVerification(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx);
    return this.verificationService.getVerificationStatus(domainId, orgId);
  }

  @Post('domains/:domainId/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify domain DNS TXT ownership' })
  async verifyDomain(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Req() req: Request,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx, [
      'OWNER',
      'ADMIN',
      'MEMBER',
    ]);
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    return this.verificationService.verifyOwnership(
      domainId,
      orgId,
      ctx.userId,
      clientIp,
    );
  }

  @Post('domains/:domainId/verification/regenerate')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Regenerate DNS TXT verification challenge' })
  async regenerateVerification(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx, [
      'OWNER',
      'ADMIN',
      'MEMBER',
    ]);
    return this.verificationService.regenerateChallenge(
      domainId,
      orgId,
      ctx.userId,
    );
  }

  // ---- Monitoring ----

  @Post('domains/:domainId/activate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Activate continuous monitoring for verified domain',
  })
  async activateMonitoring(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx, [
      'OWNER',
      'ADMIN',
      'MEMBER',
    ]);
    return this.monitoringService.enableMonitoring(orgId, domainId, ctx.userId);
  }

  @Post('domains/:domainId/pause')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pause continuous monitoring for domain' })
  async pauseMonitoring(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx, [
      'OWNER',
      'ADMIN',
      'MEMBER',
    ]);
    return this.monitoringService.pauseOrResumeMonitoring(
      orgId,
      domainId,
      ctx.userId,
      false,
    );
  }

  @Post('domains/:domainId/resume')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resume continuous monitoring for verified domain' })
  async resumeMonitoring(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx, [
      'OWNER',
      'ADMIN',
      'MEMBER',
    ]);
    return this.monitoringService.pauseOrResumeMonitoring(
      orgId,
      domainId,
      ctx.userId,
      true,
    );
  }

  @Get('domains/:domainId/monitoring')
  @ApiOperation({ summary: 'Get monitoring status for domain' })
  async getMonitoring(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx);
    return this.monitoringService.getMonitoringStatus(orgId, domainId);
  }

  @Get('domains/:domainId/monitoring/history')
  @ApiOperation({ summary: 'Get monitoring history for domain' })
  async getMonitoringHistory(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx);
    return this.monitoringService.getMonitoringHistory(orgId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Get('domains/:domainId/monitoring/findings')
  @ApiOperation({ summary: 'Get monitoring findings for domain' })
  async getMonitoringFindings(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx);
    return this.monitoringService.getMonitoringFindings(orgId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  // ---- DMARC ----

  @Get('domains/:domainId/dmarc/setup')
  @ApiOperation({ summary: 'Get DMARC reporting address setup' })
  async getDmarcSetup(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx);
    return this.dmarcService.getSetup(orgId, domainId);
  }

  @Post('domains/:domainId/dmarc/setup/rotate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate DMARC reporting address token' })
  async rotateDmarcSetup(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx, [
      'OWNER',
      'ADMIN',
    ]);
    return this.dmarcService.rotateReportingAddress(
      orgId,
      domainId,
      ctx.userId,
    );
  }

  @Get('domains/:domainId/dmarc/reports')
  @ApiOperation({ summary: 'List DMARC aggregate reports for domain' })
  async getDmarcReports(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx);
    return this.dmarcService.listReports(orgId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Get('domains/:domainId/dmarc/sources')
  @ApiOperation({ summary: 'List classified DMARC sending sources for domain' })
  async getDmarcSources(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx);
    return this.dmarcService.listSources(orgId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Get('domains/:domainId/dmarc/summary')
  @ApiOperation({ summary: 'Get DMARC aggregate summary for domain' })
  async getDmarcSummary(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx);
    return this.dmarcService.getSummary(orgId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  // ---- Alerts ----

  @Get('alerts')
  @ApiOperation({ summary: 'List security & monitoring alerts' })
  async listAlerts(
    @CurrentUser() ctx: AuthenticatedContext,
    @Query() query: ListAlertsQueryDto,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx);
    return this.notificationsService.listAlerts(orgId, query);
  }

  @Get('alerts/:alertId')
  @ApiOperation({ summary: 'Get alert details' })
  async getAlert(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('alertId', new ParseUUIDPipe()) alertId: string,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx);
    return this.notificationsService.getAlert(orgId, alertId);
  }

  @Post('alerts/:alertId/acknowledge')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Acknowledge an alert' })
  async acknowledgeAlert(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('alertId', new ParseUUIDPipe()) alertId: string,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx, [
      'OWNER',
      'ADMIN',
      'MEMBER',
    ]);
    return this.notificationsService.acknowledgeAlert(
      orgId,
      alertId,
      ctx.userId,
    );
  }

  @Post('alerts/:alertId/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resolve an alert' })
  async resolveAlert(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('alertId', new ParseUUIDPipe()) alertId: string,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx, [
      'OWNER',
      'ADMIN',
      'MEMBER',
    ]);
    return this.notificationsService.resolveAlert(orgId, alertId, ctx.userId);
  }

  // ---- Notification Preferences ----

  @Get('notification-preferences')
  @ApiOperation({ summary: 'Get notification preferences' })
  async getNotificationPreferences(@CurrentUser() ctx: AuthenticatedContext) {
    const orgId = await this.contextService.resolveOrganisationId(ctx);
    return this.notificationsService.getPreferences(orgId, ctx.userId);
  }

  @Patch('notification-preferences')
  @ApiOperation({ summary: 'Update notification preferences' })
  async updateNotificationPreferences(
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateNotificationPreferencesDto,
  ) {
    const orgId = await this.contextService.resolveOrganisationId(ctx);
    return this.notificationsService.updatePreferences(orgId, ctx.userId, dto);
  }
}
