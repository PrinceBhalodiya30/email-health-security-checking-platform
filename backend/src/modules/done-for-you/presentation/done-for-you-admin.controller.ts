import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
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
import { DoneForYouStaffService } from '../application/done-for-you-staff.service';
import { StaffJobsQueryDto, StaffUpdateJobDto } from './dto/done-for-you.dto';

/** Service-team endpoints. Platform ADMIN only. */
@ApiTags('admin')
@Controller('admin/service-jobs')
@UseGuards(AuthGuard, CsrfGuard, PlatformRoleGuard)
@RequirePlatformRole('ADMIN')
export class DoneForYouAdminController {
  constructor(private readonly staff: DoneForYouStaffService) {}

  @Get()
  @ApiOperation({ summary: 'Paid Done for You service jobs' })
  list(@Query() query: StaffJobsQueryDto) {
    return this.staff.listJobs(query);
  }

  @Get(':jobId')
  @ApiOperation({ summary: 'Service job including internal notes' })
  get(@Param('jobId', new ParseUUIDPipe()) jobId: string) {
    return this.staff.getJob(jobId);
  }

  @Patch(':jobId')
  @ApiOperation({
    summary:
      'Update status, assignment, notes, agreed fixes, before/after scans and fix plan; DONE generates the completion report',
  })
  update(
    @CurrentUser() ctx: AuthenticatedContext,
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
    @Body() dto: StaffUpdateJobDto,
  ) {
    return this.staff.updateJob(ctx.userId, jobId, dto);
  }
}
