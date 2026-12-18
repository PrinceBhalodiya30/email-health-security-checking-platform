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
import { NotificationsService } from '../application/notifications.service';
import {
  ListAlertsQueryDto,
  MarkAllAlertsReadDto,
  SendTestAlertDto,
  UpdateNotificationPreferencesDto,
} from './dto/notifications.dto';

@ApiTags('notifications')
@Controller('notifications')
@UseGuards(AuthGuard, CsrfGuard)
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get('alerts')
  @ApiOperation({
    summary: 'List monitoring & security alerts for current user',
  })
  async listAlerts(
    @CurrentUser() ctx: AuthenticatedContext,
    @Query() query: ListAlertsQueryDto,
  ) {
    return this.notificationsService.listAlerts(ctx.userId, query);
  }

  @Get('alerts/unread-count')
  @ApiOperation({ summary: 'Count unread (OPEN) alerts for the sidebar badge' })
  async getUnreadCount(@CurrentUser() ctx: AuthenticatedContext) {
    return this.notificationsService.getUnreadCount(ctx.userId);
  }

  @Post('alerts/mark-all-read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark all unread alerts as read' })
  async markAllRead(
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: MarkAllAlertsReadDto,
  ) {
    return this.notificationsService.markAllRead(ctx.userId, dto.domainId);
  }

  @Get('alerts/:alertId')
  @ApiOperation({ summary: 'Get alert details' })
  async getAlert(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('alertId', new ParseUUIDPipe()) alertId: string,
  ) {
    return this.notificationsService.getAlert(ctx.userId, alertId);
  }

  @Post('alerts/:alertId/acknowledge')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Acknowledge an alert' })
  async acknowledgeAlert(
    @Param('alertId', new ParseUUIDPipe()) alertId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.notificationsService.acknowledgeAlert(alertId, ctx.userId);
  }

  @Post('alerts/:alertId/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resolve an alert' })
  async resolveAlert(
    @Param('alertId', new ParseUUIDPipe()) alertId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.notificationsService.resolveAlert(alertId, ctx.userId);
  }

  @Post('alerts/:alertId/suppress')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Dismiss / suppress an alert' })
  async suppressAlert(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('alertId', new ParseUUIDPipe()) alertId: string,
  ) {
    return this.notificationsService.suppressAlert(ctx.userId, alertId);
  }

  @Get('preferences')
  @ApiOperation({ summary: 'Get current user notification preferences' })
  async getPreferences(@CurrentUser() ctx: AuthenticatedContext) {
    return this.notificationsService.getPreferences(ctx.userId);
  }

  @Patch('preferences')
  @ApiOperation({
    summary: 'Update current user notification preferences',
  })
  async updatePreferences(
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateNotificationPreferencesDto,
  ) {
    return this.notificationsService.updatePreferences(ctx.userId, dto);
  }

  @Post('test-alert')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send a test email alert to the current user',
  })
  async sendTestAlert(
    @CurrentUser() ctx: AuthenticatedContext,
    // Validated by the global pipe; EMAIL is the only supported channel.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    @Body() _dto: SendTestAlertDto,
  ) {
    return this.notificationsService.sendTestAlert(ctx.userId);
  }

  @Get('delivery-logs')
  @ApiOperation({ summary: 'List notification email delivery history' })
  async listDeliveryLogs(
    @CurrentUser() ctx: AuthenticatedContext,
    @Query() query: PaginationQueryDto,
  ) {
    return this.notificationsService.listDeliveryLogs(ctx.userId, {
      page: query.page,
      limit: query.limit,
    });
  }
}
