import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import {
  OrgMemberGuard,
  RequireOrgRole,
} from '../../organisations/presentation/guards/org-member.guard';
import { NotificationsService } from '../application/notifications.service';
import {
  ListAlertsQueryDto,
  UpdateNotificationPreferencesDto,
} from './dto/notifications.dto';

@ApiTags('notifications')
@Controller('organisations/:orgId/notifications')
@UseGuards(AuthGuard, CsrfGuard, OrgMemberGuard)
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get('alerts')
  @ApiOperation({
    summary: 'List monitoring & security alerts for organisation',
  })
  async listAlerts(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Query() query: ListAlertsQueryDto,
  ) {
    return this.notificationsService.listAlerts(orgId, query);
  }

  @Get('alerts/:alertId')
  @ApiOperation({ summary: 'Get alert details' })
  async getAlert(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('alertId', new ParseUUIDPipe()) alertId: string,
  ) {
    return this.notificationsService.getAlert(orgId, alertId);
  }

  @Post('alerts/:alertId/acknowledge')
  @RequireOrgRole('OWNER', 'ADMIN', 'MEMBER')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Acknowledge an alert' })
  async acknowledgeAlert(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('alertId', new ParseUUIDPipe()) alertId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.notificationsService.acknowledgeAlert(
      orgId,
      alertId,
      ctx.userId,
    );
  }

  @Post('alerts/:alertId/resolve')
  @RequireOrgRole('OWNER', 'ADMIN', 'MEMBER')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resolve an alert' })
  async resolveAlert(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('alertId', new ParseUUIDPipe()) alertId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.notificationsService.resolveAlert(orgId, alertId, ctx.userId);
  }

  @Post('alerts/:alertId/suppress')
  @RequireOrgRole('OWNER', 'ADMIN', 'MEMBER')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Dismiss / suppress an alert' })
  async suppressAlert(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('alertId', new ParseUUIDPipe()) alertId: string,
  ) {
    return this.notificationsService.suppressAlert(orgId, alertId);
  }

  @Get('preferences')
  @ApiOperation({ summary: 'Get current user notification preferences in org' })
  async getPreferences(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.notificationsService.getPreferences(orgId, ctx.userId);
  }

  @Patch('preferences')
  @ApiOperation({
    summary: 'Update current user notification preferences in org',
  })
  async updatePreferences(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateNotificationPreferencesDto,
  ) {
    return this.notificationsService.updatePreferences(orgId, ctx.userId, dto);
  }

  @Get('delivery-logs')
  @ApiOperation({ summary: 'List notification email delivery history' })
  async listDeliveryLogs(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Query() query: PaginationQueryDto,
  ) {
    return this.notificationsService.listDeliveryLogs(orgId, ctx.userId, {
      page: query.page,
      limit: query.limit,
    });
  }
}
