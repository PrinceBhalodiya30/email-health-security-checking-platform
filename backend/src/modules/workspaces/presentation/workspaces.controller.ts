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
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import { AuthGuard, CurrentUser } from '../../auth/presentation/guards/auth.guard';
import { CsrfGuard } from '../../auth/presentation/guards/csrf.guard';
import { WorkspacesService } from '../application/workspaces.service';
import {
  AcceptWorkspaceInvitationDto,
  CreateWorkspaceDto,
  CreateWorkspaceInvitationDto,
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
  @ApiOperation({ summary: 'Update workspace details' })
  update(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() ctx: AuthenticatedContext,
    @Body() dto: UpdateWorkspaceDto,
  ) {
    return this.workspaces.updateWorkspace(ctx.userId, workspaceId, dto.name);
  }

  @Delete(':workspaceId')
  @ApiOperation({ summary: 'Soft-delete a client workspace' })
  delete(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.workspaces.deleteWorkspace(ctx.userId, workspaceId);
  }

  @Post(':workspaceId/activate')
  @ApiOperation({ summary: 'Activate a workspace for the current session context' })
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
  @ApiOperation({ summary: 'List workspace members' })
  members(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.workspaces.listMembers(ctx.userId, workspaceId);
  }

  @Patch(':workspaceId/members/:memberUserId')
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
  @ApiOperation({ summary: 'Remove a workspace member' })
  removeMember(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('memberUserId', new ParseUUIDPipe()) memberUserId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.workspaces.removeMember(
      ctx.userId,
      workspaceId,
      memberUserId,
    );
  }

  @Post(':workspaceId/invitations')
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
  @ApiOperation({ summary: 'List workspace invitations' })
  listInvitations(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() ctx: AuthenticatedContext,
  ) {
    return this.workspaces.listInvitations(ctx.userId, workspaceId);
  }

  @Post(':workspaceId/invitations/:invitationId/revoke')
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
  constructor(private readonly workspaces: WorkspacesService) {}

  @Get('preview')
  @ApiOperation({ summary: 'Preview non-sensitive metadata for a workspace invitation' })
  previewInvitation(@Query('token') token?: string) {
    if (!token) {
      throw new BadRequestException('Invitation token is required.');
    }
    return this.workspaces.previewInvitation(token);
  }
}
