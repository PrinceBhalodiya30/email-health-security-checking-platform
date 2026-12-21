import { StrictBoolean } from '../../../common/dto/strict-boolean.decorator';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { FixParamsDto, toFixRequest } from './fix-params.dto';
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
import { DnsFixProposalsService } from '../application/dns-fix-proposals.service';
import {
  CLOUDFLARE_ACTIONS,
  CloudflareAction,
} from '../application/cloudflare.service';

export class ApproveFixDto {
  @ApiPropertyOptional({
    description: 'DMARC enforcement only: the policy being approved.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  policy?: string;

  @ApiPropertyOptional({
    description: 'DMARC enforcement only: the readiness snapshot reviewed.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  snapshotId?: string;
}

export class RequestHelpDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    description:
      'Customer authorises Sendora staff to apply DNS fixes directly to the connected Cloudflare zone.',
  })
  @IsOptional()
  @StrictBoolean()
  allowAdminApply?: boolean;
}

export class ProposeFixDto extends FixParamsDto {
  @IsIn([...CLOUDFLARE_ACTIONS])
  action!: CloudflareAction;

  @IsOptional()
  @IsString()
  @Length(1, 40)
  service?: string;
}

export class ApplyFixDto extends ProposeFixDto {
  /** The `changes` array returned by the preview; must still match live DNS. */
  @IsArray()
  @ArrayMinSize(1)
  expectedChanges!: unknown[];
}

const STATUSES = [
  'REQUESTED',
  'PROPOSED',
  'APPLIED',
  'REJECTED',
  'EXPIRED',
  'FAILED',
  'CLOSED',
];
export class AdminListQuery {
  @IsOptional()
  @IsIn(STATUSES)
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @IsUUID()
  serviceJobId?: string;

  @IsOptional()
  @IsIn(['LINKED', 'UNLINKED'])
  billing?: 'LINKED' | 'UNLINKED';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  pageSize?: number;
}

@ApiTags('dns-fixes')
@Controller()
@UseGuards(AuthGuard, CsrfGuard)
export class DnsFixCustomerController {
  constructor(private readonly svc: DnsFixProposalsService) {}

  @Post('domains/:domainId/fix-requests')
  @ApiOperation({ summary: 'Ask the Sendora team to help fix this domain' })
  request(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: RequestHelpDto,
  ) {
    return this.svc.request(
      ctx.userId,
      domainId,
      dto.note,
      dto.allowAdminApply === true,
    );
  }

  @Get('domains/:domainId/fix-requests/eligibility')
  @ApiOperation({
    summary: 'Whether staff-assisted DNS help is available (Done for You)',
  })
  eligibility(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.svc.helpEligibility(ctx.userId, domainId);
  }

  @Get('workspaces/:workspaceId/fix-proposals')
  @ApiOperation({ summary: 'List help requests and proposed fixes' })
  list(
    @Param('workspaceId', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.svc.list(ctx.userId, id);
  }

  @Post('workspaces/:workspaceId/fix-proposals/:proposalId/approve')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Approve a proposed fix (OWNER/ADMIN); applies it now',
  })
  approve(
    @Param('workspaceId', new ParseUUIDPipe()) id: string,
    @Param('proposalId', new ParseUUIDPipe()) proposalId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() body: ApproveFixDto,
  ) {
    return this.svc.approve(ctx.userId, id, proposalId, body);
  }

  @Post('workspaces/:workspaceId/fix-proposals/:proposalId/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reject a proposed fix (OWNER/ADMIN)' })
  reject(
    @Param('workspaceId', new ParseUUIDPipe()) id: string,
    @Param('proposalId', new ParseUUIDPipe()) proposalId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.svc.reject(ctx.userId, id, proposalId);
  }
}

@ApiTags('admin')
@Controller('admin/dns-fixes')
@UseGuards(AuthGuard, CsrfGuard, PlatformRoleGuard)
@RequirePlatformRole('ADMIN')
export class DnsFixAdminController {
  constructor(private readonly svc: DnsFixProposalsService) {}

  @Get()
  @ApiOperation({ summary: 'Help requests across all workspaces (staff)' })
  list(@Query() q: AdminListQuery) {
    return this.svc.adminList(q);
  }

  @Post('from-service-job/:jobId')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Find or open a DNS fix request linked to a paid Done for You service job',
  })
  ensureForServiceJob(
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.svc.adminEnsureForServiceJob(ctx.userId, jobId);
  }

  @Post(':id/preview')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Preview the exact DNS change a proposal would make (read-only)',
  })
  preview(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ProposeFixDto,
  ) {
    return this.svc.adminPreview(id, toFixRequest(dto));
  }

  @Post(':id/propose')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Propose an exact DNS change; the customer must approve it',
  })
  propose(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: ProposeFixDto,
  ) {
    return this.svc.adminPropose(ctx.userId, id, toFixRequest(dto));
  }

  @Post(':id/apply')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Apply a previewed DNS change directly (only if the customer authorised it)',
  })
  apply(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: ApplyFixDto,
  ) {
    return this.svc.adminApply(
      ctx.userId,
      id,
      toFixRequest(dto),
      dto.expectedChanges,
    );
  }

  @Post(':id/close')
  @HttpCode(200)
  @ApiOperation({ summary: 'Close a request (handled manually or declined)' })
  close(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: RequestHelpDto,
  ) {
    return this.svc.adminClose(ctx.userId, id, dto.note);
  }
}
