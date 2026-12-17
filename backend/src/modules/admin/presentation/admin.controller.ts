import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Optional,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { QueueHealthService } from '../../../infrastructure/queue/queue-health.service';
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
import {
  AdminListQueryDto,
  AdminRevokeSessionsDto,
  AdminUpdateUserRoleDto,
  AdminUsersQueryDto,
} from './dto/admin.dto';

/** Returns the requested sort column only when it is whitelisted for the endpoint. */
function pickSort<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
): T | undefined {
  return allowed.find((candidate) => candidate === value);
}

@ApiTags('admin')
@Controller('admin')
@UseGuards(AuthGuard, CsrfGuard, PlatformRoleGuard)
@RequirePlatformRole('ADMIN')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    @Optional() private readonly queueHealthService?: QueueHealthService,
    @Optional() private readonly rateLimitService?: RateLimitService,
  ) {}

  private async enforceWriteRateLimit(
    actorUserId: string,
    action: string,
    limit: number,
  ): Promise<void> {
    if (!this.rateLimitService) return;
    const rate = await this.rateLimitService.consume(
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

  @Get('overview')
  @ApiOperation({ summary: 'Get platform-wide admin overview metrics' })
  getOverview(@Query('window') window?: string) {
    const validWindow =
      window === '24h' ||
      window === '7d' ||
      window === '30d' ||
      window === 'all'
        ? window
        : undefined;
    return this.adminService.getOverview(validWindow);
  }

  @Get('users')
  @ApiOperation({ summary: 'List platform users (ADMIN only)' })
  listUsers(@Query() query: AdminUsersQueryDto) {
    return this.adminService.listUsers(
      query.page,
      query.limit,
      query.search,
      query.role,
      {
        sort: pickSort(query.sort, [
          'created_at',
          'last_login_at',
          'email',
          'role',
        ]),
        order: query.order,
        accountStatus: query.accountStatus,
      },
    );
  }

  @Get('users/:userId')
  @ApiOperation({ summary: 'Get user detail and active sessions (ADMIN only)' })
  getUserDetail(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.adminService.getUserDetail(userId, ctx.userId);
  }

  @Post('users/:userId/revoke-sessions')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Force sign-out all active sessions for a user' })
  async revokeUserSessions(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: AdminRevokeSessionsDto,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    await this.enforceWriteRateLimit(ctx.userId, 'revoke_sessions', 30);
    return this.adminService.revokeUserSessions(userId, ctx.userId, dto.reason);
  }

  @Patch('users/:userId/role')
  @ApiOperation({ summary: 'Update a user platform role (ADMIN only)' })
  async updateUserRole(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: AdminUpdateUserRoleDto,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    await this.enforceWriteRateLimit(ctx.userId, 'update_role', 20);
    return this.adminService.updateUserRole(
      userId,
      dto.role,
      ctx.userId,
      dto.reason,
    );
  }

  @Get('scans')
  @ApiOperation({ summary: 'List recent platform scans (ADMIN only)' })
  listScans(@Query() query: AdminListQueryDto) {
    return this.adminService.listScans(
      query.page,
      query.limit,
      query.search,
      query.status,
      query.scope,
      {
        sort: pickSort(query.sort, [
          'created_at',
          'completed_at',
          'score_total',
          'normalized_domain',
          'status',
        ]),
        order: query.order,
      },
    );
  }

  @Get('scans/:scanId')
  @ApiOperation({
    summary: 'Get scan detail with per-check evidence (ADMIN only)',
  })
  getScanDetail(
    @Param('scanId', new ParseUUIDPipe()) scanId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.adminService.getScanDetail(scanId, ctx.userId);
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'List recent platform audit logs (ADMIN only)' })
  listAuditLogs(@Query() query: AdminListQueryDto) {
    return this.adminService.listAuditLogs(
      query.page,
      query.limit,
      query.search,
      query.action,
      query.entityType,
    );
  }

  @Get('system/queues')
  @ApiOperation({ summary: 'Inspect all BullMQ queues health (ADMIN only)' })
  getSystemQueues() {
    if (!this.queueHealthService) {
      return { redisConnected: false, queues: [] };
    }
    return this.queueHealthService.getAllQueuesHealth();
  }

  @Get('monitoring')
  @ApiOperation({
    summary: 'Inspect monitored domains and alert delivery status (ADMIN only)',
  })
  getMonitoringOperations(@Query() query: AdminListQueryDto) {
    return this.adminService.getMonitoringOperations(
      query.page,
      query.limit,
      query.search,
      query.failingOnly === 'true',
    );
  }

  @Get('abuse')
  @ApiOperation({
    summary:
      'Inspect anonymous scan volume, IP hashes, and policy blocks (ADMIN only)',
  })
  getAbuseOverview(@Query('windowHours') windowHours?: string) {
    const parsed = windowHours === '168' ? 168 : 24;
    return this.adminService.getAbuseOverview(parsed);
  }
}
