import { Global, Module } from '@nestjs/common';
import { WorkspacesService } from './application/workspaces.service';
import { WorkspaceAccessService } from './application/workspace-access.service';
import { WorkspaceRoleGuard } from './presentation/guards/workspace-role.guard';
import {
  PublicWorkspaceInvitationsController,
  WorkspacesController,
} from './presentation/workspaces.controller';

@Global()
@Module({
  controllers: [WorkspacesController, PublicWorkspaceInvitationsController],
  providers: [WorkspaceAccessService, WorkspacesService, WorkspaceRoleGuard],
  exports: [WorkspaceAccessService, WorkspacesService, WorkspaceRoleGuard],
})
export class WorkspacesModule {}
