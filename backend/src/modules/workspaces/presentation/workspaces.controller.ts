import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  HttpException,
  HttpStatus,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import {
  AuthGuard,
  CurrentUser,
} from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import {
  RequireWorkspaceRole,
  WorkspaceRoleGuard,
} from './guards/workspace-role.guard';
import { WorkspaceBrandingService } from '../application/workspace-branding.service';
import { WorkspacesService } from '../application/workspaces.service';
import {
  AcceptWorkspaceInvitationDto,
  CreateWorkspaceDto,
  CreateWorkspaceInvitationDto,
  UpdateWorkspaceBrandingDto,
  UpdateWorkspaceDto,
  UpdateWorkspaceMemberDto,
} from './dto/workspaces.dto';

@ApiTags('workspaces')
@Controller('workspaces')
@UseGuards(AuthGuard, CsrfGuard)
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Get()
  @ApiOperation({ summary: 'List workspaces accessible to the current user' })
  list(@CurrentUser() ctx: AuthenticatedContext) {
    return this.workspaces.ensureAndList(ctx.userId);
  }

  @Post()
  @ApiOperation({ summary: 'Create a client workspace' })
  create(
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: CreateWorkspaceDto,
  ) {
    return this.workspaces.createWorkspace(ctx.userId, dto.name);
  }

  @Get(':workspaceId')
  @ApiOperation({ summary: 'Get workspace details' })
  get(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.workspaces.getWorkspace(ctx.userId, workspaceId);
  }

  @Patch(':workspaceId')
  @UseGuards(WorkspaceRoleGuard)
  @RequireWorkspaceRole('OWNER')
  @ApiOperation({ summary: 'Update workspace details' })
  update(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateWorkspaceDto,
  ) {
    return this.workspaces.updateWorkspace(ctx.userId, workspaceId, dto.name);
  }

  @Delete(':workspaceId')
  @UseGuards(WorkspaceRoleGuard)
  @RequireWorkspaceRole('OWNER')
  @ApiOperation({ summary: 'Soft-delete a client workspace' })
  delete(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.workspaces.deleteWorkspace(ctx.userId, workspaceId);
  }

  @Post(':workspaceId/activate')
  @ApiOperation({
    summary: 'Activate a workspace for the current session context',
  })
  activate(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.workspaces.activateWorkspace(ctx.userId, workspaceId);
  }

  @Get(':workspaceId/overview')
  @ApiOperation({ summary: 'Get workspace client overview metrics' })
  overview(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.workspaces.getOverview(ctx.userId, workspaceId);
  }

  @Get(':workspaceId/members')
  @UseGuards(WorkspaceRoleGuard)
  @RequireWorkspaceRole('OWNER', 'ADMIN')
  @ApiOperation({ summary: 'List workspace members' })
  members(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.workspaces.listMembers(ctx.userId, workspaceId);
  }

  @Patch(':workspaceId/members/:memberUserId')
  @UseGuards(WorkspaceRoleGuard)
  @RequireWorkspaceRole('OWNER', 'ADMIN')
  @ApiOperation({ summary: 'Update a workspace member role' })
  updateMember(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('memberUserId', new ParseUUIDPipe()) memberUserId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateWorkspaceMemberDto,
  ) {
    return this.workspaces.updateMemberRole(
      ctx.userId,
      workspaceId,
      memberUserId,
      dto.role,
    );
  }

  @Delete(':workspaceId/members/:memberUserId')
  @UseGuards(WorkspaceRoleGuard)
  @RequireWorkspaceRole('OWNER', 'ADMIN')
  @ApiOperation({ summary: 'Remove a workspace member' })
  removeMember(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('memberUserId', new ParseUUIDPipe()) memberUserId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.workspaces.removeMember(ctx.userId, workspaceId, memberUserId);
  }

  @Post(':workspaceId/invitations')
  @UseGuards(WorkspaceRoleGuard)
  @RequireWorkspaceRole('OWNER', 'ADMIN')
  @ApiOperation({ summary: 'Create a workspace invitation' })
  createInvitation(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: CreateWorkspaceInvitationDto,
  ) {
    return this.workspaces.createInvitation(
      ctx.userId,
      workspaceId,
      dto.email,
      dto.role,
    );
  }

  @Get(':workspaceId/invitations')
  @UseGuards(WorkspaceRoleGuard)
  @RequireWorkspaceRole('OWNER', 'ADMIN')
  @ApiOperation({ summary: 'List workspace invitations' })
  listInvitations(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.workspaces.listInvitations(ctx.userId, workspaceId);
  }

  @Post(':workspaceId/invitations/:invitationId/revoke')
  @UseGuards(WorkspaceRoleGuard)
  @RequireWorkspaceRole('OWNER', 'ADMIN')
  @ApiOperation({ summary: 'Revoke a pending workspace invitation' })
  revokeInvitation(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('invitationId', new ParseUUIDPipe()) invitationId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.workspaces.revokeInvitation(
      ctx.userId,
      workspaceId,
      invitationId,
    );
  }

  @Post('invitations/accept')
  @ApiOperation({ summary: 'Accept an authenticated workspace invitation' })
  acceptInvitation(
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: AcceptWorkspaceInvitationDto,
  ) {
    if (!dto.token) {
      throw new BadRequestException('Invitation token is required.');
    }
    return this.workspaces.acceptInvitation(ctx.userId, dto.token);
  }
}

@ApiTags('workspaces')
@Controller('workspaces/invitations')
export class PublicWorkspaceInvitationsController {
  constructor(
    private readonly workspaces: WorkspacesService,
    private readonly rateLimitService: RateLimitService,
  ) {}

  @Get('preview')
  @ApiOperation({
    summary: 'Preview non-sensitive metadata for a workspace invitation',
  })
  async previewInvitation(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Query('token') token?: string,
  ) {
    // Public, unauthenticated token lookup: throttle per IP to stop guessing.
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const rate = await this.rateLimitService.consume(
      `ratelimit:workspace:invitation-preview:ip:${clientIp}`,
      30,
      60,
    );
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: 'Too many requests. Please retry shortly.',
          retryAfterSeconds: rate.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (!token) {
      throw new BadRequestException('Invitation token is required.');
    }
    return this.workspaces.previewInvitation(token);
  }
}

@ApiTags('workspaces')
@Controller('workspaces/:workspaceId/branding')
@UseGuards(AuthGuard, CsrfGuard)
export class WorkspaceBrandingController {
  constructor(private readonly branding: WorkspaceBrandingService) {}

  @Get()
  @ApiOperation({ summary: 'Get workspace branding (any member)' })
  get(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.branding.get(ctx.userId, workspaceId);
  }

  @Put()
  @ApiOperation({ summary: 'Replace workspace branding (OWNER/ADMIN)' })
  update(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateWorkspaceBrandingDto,
  ) {
    return this.branding.update(ctx.userId, workspaceId, dto);
  }
}
