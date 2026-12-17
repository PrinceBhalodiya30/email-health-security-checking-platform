import {
  Body,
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
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import {
  PlatformRoleGuard,
  RequirePlatformRole,
} from '../../auth/presentation/guards/platform-role.guard';
import { AdminService } from '../application/admin.service';
import { buildAuditContext } from '../application/admin-audit';
import { AdminOperationsService } from '../application/admin-operations.service';
import {
  AdminActivityQueryDto,
  AdminDeleteDomainDto,
  AdminDeleteUserDto,
  AdminDmarcImportsQueryDto,
  AdminDmarcReprocessDto,
  AdminDmarcWindowQueryDto,
  AdminDomainsQueryDto,
  AdminNotificationLogsQueryDto,
  AdminReactivateDto,
  AdminReasonDto,
  AdminRetryDto,
} from './dto/admin-ops.dto';

const QUEUE_NAME_PATTERN = /^[a-z][a-z-]{1,40}$/;

/**
 * Admin operations. Every route is ADMIN-only (guards below), every write is
 * CSRF-protected, rate limited and audited by the service.
 */
@ApiTags('admin')
@Controller('admin')
@UseGuards(AuthGuard, CsrfGuard, PlatformRoleGuard)
@RequirePlatformRole('ADMIN')
export class AdminOperationsController {
  constructor(
    private readonly ops: AdminOperationsService,
    private readonly adminService: AdminService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly rateLimit?: RateLimitService,
  ) {}

  private audit(req: Request) {
    return buildAuditContext(req, this.config);
  }

  private async limitWrites(actorUserId: string, action: string, limit = 30) {
    if (!this.rateLimit) return;
    const rate = await this.rateLimit.consume(
      `ratelimit:admin:${action}:${actorUserId}`,
      limit,
      3600,
    );
    if (!rate.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: 'Too many admin write requests. Please try again later.',
          retryAfterSeconds: rate.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  // ----- users
  @Get('users/:userId/activity')
  @ApiOperation({ summary: 'Recent audit activity and scans for a user' })
  getUserActivity(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Query() query: AdminActivityQueryDto,
  ) {
    return this.adminService.getUserActivity(userId, query.page, query.limit);
  }

  @Post('users/:userId/suspend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Suspend an account: blocks sign-in, revokes sessions, pauses monitors. Refuses self and the last active admin.',
  })
  async suspendUser(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: AdminReasonDto,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    await this.limitWrites(ctx.userId, 'suspend_user', 20);
    return this.adminService.suspendUser(
      userId,
      ctx.userId,
      dto.reason,
      this.audit(req),
    );
  }

  @Post('users/:userId/reactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Lift a suspension (monitors stay paused)' })
  async reactivateUser(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: AdminReactivateDto,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    await this.limitWrites(ctx.userId, 'reactivate_user', 20);
    return this.adminService.reactivateUser(
      userId,
      ctx.userId,
      dto.reason,
      this.audit(req),
    );
  }

  @Delete('users/:userId')
  @ApiOperation({
    summary:
      'Erase a user account (anonymise PII, revoke sessions, remove owned data). Refuses self and last admin.',
  })
  async deleteUser(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: AdminDeleteUserDto,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    await this.limitWrites(ctx.userId, 'delete_user', 10);
    return this.adminService.deleteUser(
      userId,
      ctx.userId,
      dto,
      this.audit(req),
    );
  }

  // ----- domains
  @Get('domains')
  @ApiOperation({ summary: 'List all domains across the platform' })
  listDomains(@Query() query: AdminDomainsQueryDto) {
    return this.ops.listDomains(query);
  }

  @Get('domains/:domainId')
  @ApiOperation({ summary: 'Domain detail with owner, monitoring and scans' })
  getDomain(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    return this.ops.getDomain(domainId, ctx.userId, this.audit(req));
  }

  @Delete('domains/:domainId')
  @ApiOperation({
    summary: 'Audited domain removal (soft delete + stop monitoring)',
  })
  async removeDomain(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Body() dto: AdminDeleteDomainDto,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    await this.limitWrites(ctx.userId, 'remove_domain', 30);
    return this.ops.removeDomain(domainId, ctx.userId, dto, this.audit(req));
  }

  @Post('domains/:domainId/suspend-monitoring')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Abuse action: stop monitoring a domain' })
  async suspendMonitoring(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Body() dto: AdminReasonDto,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    await this.limitWrites(ctx.userId, 'suspend_monitoring', 30);
    return this.ops.suspendDomainMonitoring(
      domainId,
      ctx.userId,
      dto.reason,
      this.audit(req),
    );
  }

  @Post('domains/:domainId/resume-monitoring')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Resume monitoring that an admin suspended (409 if nothing was admin-suspended)',
  })
  async resumeMonitoring(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Body() dto: AdminReasonDto,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    await this.limitWrites(ctx.userId, 'resume_monitoring', 30);
    return this.ops.resumeDomainMonitoring(
      domainId,
      ctx.userId,
      dto.reason,
      this.audit(req),
    );
  }

  @Post('domains/:domainId/revoke-verification')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Abuse action: revoke verified ownership' })
  async revokeVerification(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Body() dto: AdminReasonDto,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    await this.limitWrites(ctx.userId, 'revoke_verification', 30);
    return this.ops.revokeDomainVerification(
      domainId,
      ctx.userId,
      dto.reason,
      this.audit(req),
    );
  }

  // ----- scans & queues
  @Post('scans/:scanId/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Re-queue a FAILED scan' })
  async retryScan(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @Body() dto: AdminRetryDto,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    await this.limitWrites(ctx.userId, 'retry_scan', 60);
    return this.ops.retryScan(scanId, ctx.userId, dto.reason, this.audit(req));
  }

  @Get('system/queue-performance')
  @ApiOperation({
    summary: 'Queue counters, failures and scan runtime figures',
  })
  getQueuePerformance() {
    return this.ops.getQueuePerformance();
  }

  @Post('system/queues/:queueName/jobs/:jobId/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Retry one failed BullMQ job' })
  async retryJob(
    @Param('queueName') queueName: string,
    @Param('jobId') jobId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    if (!QUEUE_NAME_PATTERN.test(queueName) || jobId.length > 200) {
      throw new HttpException(
        'Invalid queue or job id.',
        HttpStatus.BAD_REQUEST,
      );
    }
    await this.limitWrites(ctx.userId, 'retry_job', 60);
    return this.ops.retryQueueJob(
      queueName,
      jobId,
      ctx.userId,
      this.audit(req),
    );
  }

  @Get('system/health')
  @ApiOperation({
    summary: 'Redis, worker heartbeat, schedulers, email provider and queues',
  })
  getSystemHealth() {
    return this.ops.getSystemHealth();
  }

  // ----- notifications
  @Get('notifications/logs')
  @ApiOperation({ summary: 'Notification delivery logs' })
  listNotificationLogs(@Query() query: AdminNotificationLogsQueryDto) {
    return this.ops.listNotificationLogs(query);
  }

  @Post('notifications/logs/:logId/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Retry a FAILED notification delivery' })
  async retryNotification(
    @Param('logId', new ParseUUIDPipe()) logId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    await this.limitWrites(ctx.userId, 'retry_notification', 60);
    return this.ops.retryNotification(logId, ctx.userId, this.audit(req));
  }

  // ----- DMARC
  @Get('dmarc/stats')
  @ApiOperation({ summary: 'DMARC import statistics, failures and storage' })
  getDmarcStats(@Query() query: AdminDmarcWindowQueryDto) {
    return this.ops.getDmarcStats(query.window ?? '30d');
  }

  @Get('dmarc/imports')
  @ApiOperation({ summary: 'DMARC imports with status and parsing failures' })
  listDmarcImports(@Query() query: AdminDmarcImportsQueryDto) {
    return this.ops.listDmarcImports(query);
  }

  @Post('dmarc/imports/:importId/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Retry a FAILED DMARC import' })
  async retryDmarcImport(
    @Param('importId', new ParseUUIDPipe()) importId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    await this.limitWrites(ctx.userId, 'retry_dmarc', 60);
    return this.ops.retryDmarcImport(importId, ctx.userId, this.audit(req));
  }

  @Post('dmarc/reprocess')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary:
      'Re-parse already-processed DMARC reports with the current sender-identification rules',
  })
  async reprocessDmarcReports(
    @Body() dto: AdminDmarcReprocessDto,
    @CurrentUser() ctx: AuthenticatedContext,
    @Req() req: Request,
  ) {
    await this.limitWrites(ctx.userId, 'reprocess_dmarc', 10);
    return this.ops.reprocessDmarcReports(dto, ctx.userId, this.audit(req));
  }
}
