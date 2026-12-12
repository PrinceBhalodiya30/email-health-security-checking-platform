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
import { IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';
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

export class RequestHelpDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ProposeFixDto {
  @IsIn([...CLOUDFLARE_ACTIONS])
  action!: CloudflareAction;

  @IsOptional()
  @IsString()
  @Length(1, 40)
  service?: string;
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
}

@ApiTags('dns-fixes')
@Controller()
@UseGuards(AuthGuard, CsrfGuard)
export class DnsFixCustomerController {
  constructor(private readonly svc: DnsFixProposalsService) {}

  @Post('domains/:domainId/fix-requests')
  @ApiOperation({ summary: 'Ask the DomainPulse team to help fix this domain' })
  request(
    @Param('domainId', new ParseUUIDPipe()) domainId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: RequestHelpDto,
  ) {
    return this.svc.request(ctx.userId, domainId, dto.note);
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
  ) {
    return this.svc.approve(ctx.userId, id, proposalId);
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
    return this.svc.adminList(q.status);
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
    return this.svc.adminPropose(ctx.userId, id, dto);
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
