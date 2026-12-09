import { Module } from '@nestjs/common';
import { WorkspacesService } from './application/workspaces.service';
import { WorkspaceAccessService } from './application/workspace-access.service';
import { WorkspacesController } from './presentation/workspaces.controller';

@Module({
  controllers: [WorkspacesController],
  providers: [WorkspaceAccessService, WorkspacesService],
  exports: [WorkspaceAccessService, WorkspacesService],
})
export class WorkspacesModule {}
