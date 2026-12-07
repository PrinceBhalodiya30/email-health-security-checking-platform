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
import { IsIn } from 'class-validator';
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
import { MonitoringService } from '../application/monitoring.service';

class UpdateLookalikeStatusDto {
  @IsIn(['NEW', 'REVIEWED', 'DISMISSED', 'REPORTED', 'TAKEN_DOWN'])
  status!: 'NEW' | 'REVIEWED' | 'DISMISSED' | 'REPORTED' | 'TAKEN_DOWN';
}

@ApiTags('monitoring')
@Controller('organisations/:orgId/domains/:domainId/monitoring')
@UseGuards(AuthGuard, CsrfGuard, OrgMemberGuard)
export class MonitoringController {
  constructor(private readonly monitoringService: MonitoringService) {}

  @Post('enable')
  @RequireOrgRole('OWNER', 'ADMIN', 'MEMBER')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Enable scheduled monitoring for a verified managed domain',
  })
  async enable(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.monitoringService.enableMonitoring(orgId, domainId, ctx.userId);
  }

  @Post('pause')
  @RequireOrgRole('OWNER', 'ADMIN', 'MEMBER')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pause scheduled monitoring for domain' })
  async pause(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.monitoringService.pauseOrResumeMonitoring(
      orgId,
      domainId,
      ctx.userId,
      false,
    );
  }

  @Post('resume')
  @RequireOrgRole('OWNER', 'ADMIN', 'MEMBER')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resume scheduled monitoring for verified domain' })
  async resume(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.monitoringService.pauseOrResumeMonitoring(
      orgId,
      domainId,
      ctx.userId,
      true,
    );
  }

  @Delete()
  @RequireOrgRole('OWNER', 'ADMIN')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Disable and remove scheduled monitoring for domain',
  })
  async disable(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.monitoringService.disableMonitoring(
      orgId,
      domainId,
      ctx.userId,
    );
  }

  @Get()
  @ApiOperation({ summary: 'Get monitoring status for domain' })
  async getStatus(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
  ) {
    return this.monitoringService.getMonitoringStatus(orgId, domainId);
  }

  @Get('history')
  @ApiOperation({ summary: 'Get monitoring execution and change history' })
  async getHistory(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.monitoringService.getMonitoringHistory(orgId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Get('findings')
  @ApiOperation({ summary: 'Get persisted monitoring findings for domain' })
  async getFindings(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.monitoringService.getMonitoringFindings(orgId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Get('lookalikes')
  @ApiOperation({ summary: 'List observed lookalike domains for domain' })
  async getLookalikes(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.monitoringService.getDomainLookalikes(orgId, domainId, {
      page: query.page,
      limit: query.limit,
    });
  }

  @Patch('lookalikes/:lookalikeId')
  @RequireOrgRole('OWNER', 'ADMIN', 'MEMBER')
  @ApiOperation({ summary: 'Update review status for a lookalike domain' })
  async updateLookalikeStatus(
    @Param('orgId', new ParseUUIDPipe()) orgId: string,
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @Param('lookalikeId', new ParseUUIDPipe()) lookalikeId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateLookalikeStatusDto,
  ) {
    return this.monitoringService.updateLookalikeStatus(
      orgId,
      domainId,
      lookalikeId,
      ctx.userId,
      dto.status,
    );
  }
}
