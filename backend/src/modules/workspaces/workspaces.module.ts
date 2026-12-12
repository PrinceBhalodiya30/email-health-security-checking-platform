import { Global, Module } from '@nestjs/common';
import { WorkspacesService } from './application/workspaces.service';
import { WorkspaceAccessService } from './application/workspace-access.service';
import { WorkspaceBrandingService } from './application/workspace-branding.service';
import { WorkspaceRoleGuard } from './presentation/guards/workspace-role.guard';
import {
  PublicWorkspaceInvitationsController,
  WorkspaceBrandingController,
  WorkspacesController,
} from './presentation/workspaces.controller';

@Global()
@Module({
  controllers: [
    WorkspacesController,
    WorkspaceBrandingController,
    PublicWorkspaceInvitationsController,
  ],
  providers: [
    WorkspaceAccessService,
    WorkspacesService,
    WorkspaceBrandingService,
    WorkspaceRoleGuard,
  ],
  exports: [
    WorkspaceAccessService,
    WorkspacesService,
    WorkspaceBrandingService,
    WorkspaceRoleGuard,
  ],
})
export class WorkspacesModule {}
