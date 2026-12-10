import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  WorkspaceAccessService,
  WorkspaceRole,
} from '../../application/workspace-access.service';

export const WORKSPACE_ROLES_KEY = 'workspace_roles';

export interface WorkspaceRequestContext {
  workspaceId: string;
  role: WorkspaceRole;
}

export const RequireWorkspaceRole = (...roles: WorkspaceRole[]) =>
  SetMetadata(WORKSPACE_ROLES_KEY, roles);

export const CurrentWorkspace = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): WorkspaceRequestContext | undefined => {
    const req = ctx.switchToHttp().getRequest<{
      workspaceContext?: WorkspaceRequestContext;
    }>();
    return req.workspaceContext;
  },
);

@Injectable()
export class WorkspaceRoleGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly workspaceAccess: WorkspaceAccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredRoles = this.reflector.getAllAndOverride<WorkspaceRole[]>(
      WORKSPACE_ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const req = context.switchToHttp().getRequest<{
      authUser?: { userId?: string };
      params?: Record<string, string | undefined>;
      headers?: Record<string, string | string[] | undefined>;
      workspaceContext?: WorkspaceRequestContext;
    }>();

    const userId = req.authUser?.userId;
    if (!userId) {
      throw new UnauthorizedException('Authentication required.');
    }

    const paramWorkspaceId = req.params?.workspaceId?.trim();
    const rawHeader = req.headers?.['x-workspace-id'];
    const headerWorkspaceId = Array.isArray(rawHeader)
      ? rawHeader[0]?.trim()
      : rawHeader?.trim();

    const workspaceId =
      paramWorkspaceId ||
      headerWorkspaceId ||
      (await this.workspaceAccess.getActiveWorkspaceId(userId));

    if (!workspaceId) {
      throw new ForbiddenException('No active workspace selected.');
    }

    const membership = await this.workspaceAccess.assertMembership(
      userId,
      workspaceId,
    );
    this.workspaceAccess.assertRoles(membership, requiredRoles);

    req.workspaceContext = {
      workspaceId,
      role: membership.role as WorkspaceRole,
    };
    return true;
  }
}
