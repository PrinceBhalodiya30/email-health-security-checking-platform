import {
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
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination-query.dto';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import {
  ALLOWED_INTERVAL_HOURS,
  MonitoringService,
} from '../application/monitoring.service';

class UpdateLookalikeStatusDto {
  @IsIn(['NEW', 'REVIEWED', 'DISMISSED', 'REPORTED', 'TAKEN_DOWN', 'OWNED'])
  status!:
    'NEW' | 'REVIEWED' | 'DISMISSED' | 'REPORTED' | 'TAKEN_DOWN' | 'OWNED';
}

class EnableMonitoringDto {
  @IsOptional()
  @IsIn([...ALLOWED_INTERVAL_HOURS])
  intervalHours?: number;
}

class UpdateMonitoringScheduleDto {
  @IsIn([...ALLOWED_INTERVAL_HOURS])
  intervalHours!: number;
}

@ApiTags('monitoring')
@Controller('domains/:domainId/monitoring')
@UseGuards(AuthGuard, CsrfGuard)
export class MonitoringController {
  constructor(private readonly monitoringService: MonitoringService) {}

  @Post('enable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Enable scheduled monitoring for a verified managed domain',
  })
  async enable(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto?: EnableMonitoringDto,
  ) {
    return this.monitoringService.enableMonitoring(
      domainId,
      ctx.userId,
      dto?.intervalHours,
    );
  }

  @Patch()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Update the monitoring interval without changing its active state',
  })
  async updateSchedule(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateMonitoringScheduleDto,
  ) {
    return this.monitoringService.updateMonitoringSchedule(
      domainId,
      ctx.userId,
      dto.intervalHours,
    );
  }

  @Post('run-now')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Queue a monitoring check immediately (throttled per domain)',
  })
  async runNow(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.monitoringService.runMonitoringNow(domainId, ctx.userId);
  }

  @Post('pause')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pause scheduled monitoring for domain' })
  async pause(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.monitoringService.pauseOrResumeMonitoring(
      domainId,
      ctx.userId,
      false,
    );
  }

  @Post('resume')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resume scheduled monitoring for verified domain' })
  async resume(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.monitoringService.pauseOrResumeMonitoring(
      domainId,
      ctx.userId,
      true,
    );
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Disable and remove scheduled monitoring for domain',
  })
  async disable(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.monitoringService.disableMonitoring(domainId, ctx.userId);
  }

  @Get()
  @ApiOperation({ summary: 'Get monitoring status for domain' })
  async getStatus(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    return this.monitoringService.getMonitoringStatus(ctx.userId, domainId);
  }

  @Get('history')
  @ApiOperation({ summary: 'Get monitoring execution and change history' })
  async getHistory(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.monitoringService.getMonitoringHistory(ctx.userId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Get('findings')
  @ApiOperation({ summary: 'Get persisted monitoring findings for domain' })
  async getFindings(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.monitoringService.getMonitoringFindings(ctx.userId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Get('lookalikes')
  @ApiOperation({ summary: 'List observed lookalike domains for domain' })
  async getLookalikes(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.monitoringService.getDomainLookalikes(ctx.userId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Patch('lookalikes/:lookalikeId')
  @ApiOperation({ summary: 'Update review status for a lookalike domain' })
  async updateLookalikeStatus(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Param('lookalikeId', new ParseUUIDPipe()) lookalikeId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateLookalikeStatusDto,
  ) {
    return this.monitoringService.updateLookalikeStatus(
      domainId,
      lookalikeId,
      ctx.userId,
      dto.status,
    );
  }
}

@ApiTags('monitoring')
@Controller('workspaces/:workspaceId/monitoring')
@UseGuards(AuthGuard, CsrfGuard)
export class WorkspaceMonitoringController {
  constructor(private readonly monitoringService: MonitoringService) {}

  @Get('summary')
  @ApiOperation({
    summary: 'Monitoring overview for every protected domain in a workspace',
  })
  async getSummary(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
  ) {
    return this.monitoringService.getWorkspaceMonitoringSummary(
      ctx.userId,
      workspaceId,
    );
  }
}
