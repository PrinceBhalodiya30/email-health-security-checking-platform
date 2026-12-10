import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { WorkspaceAccessService } from '../../application/workspace-access.service';
import { WorkspaceRoleGuard } from './workspace-role.guard';

describe('WorkspaceRoleGuard', () => {
  const createContext = (overrides: {
    userId?: string;
    params?: Record<string, string>;
    headers?: Record<string, string>;
  }): { context: ExecutionContext; req: Record<string, unknown> } => {
    const req: Record<string, unknown> = {
      authUser: overrides.userId ? { userId: overrides.userId } : undefined,
      params: overrides.params ?? {},
      headers: overrides.headers ?? {},
    };
    const context = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => req,
      }),
    } as unknown as ExecutionContext;
    return { context, req };
  };

  it('allows access when no workspace roles metadata is required', async () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(undefined),
    } as unknown as Reflector;
    const access = new WorkspaceAccessService({} as never);
    const guard = new WorkspaceRoleGuard(reflector, access);
    const { context } = createContext({ userId: 'user-1' });

    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('uses X-Workspace-Id header and blocks VIEWER when write role is required', async () => {
    const reflector = {
      getAllAndOverride: jest
        .fn()
        .mockReturnValue(['OWNER', 'ADMIN', 'MEMBER']),
    } as unknown as Reflector;
    const access = new WorkspaceAccessService({
      workspace_memberships: {
        findFirst: jest.fn().mockResolvedValue({
          workspace_id: 'ws-header',
          user_id: 'user-1',
          role: 'VIEWER',
          workspace: { id: 'ws-header' },
        }),
      },
      users: { findUnique: jest.fn() },
    } as never);

    const guard = new WorkspaceRoleGuard(reflector, access);
    const { context } = createContext({
      userId: 'user-1',
      headers: { 'x-workspace-id': 'ws-header' },
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('falls back to active_workspace_id and attaches workspaceContext on success', async () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(['OWNER', 'ADMIN']),
    } as unknown as Reflector;
    const access = new WorkspaceAccessService({
      workspace_memberships: {
        findFirst: jest.fn().mockResolvedValue({
          workspace_id: 'ws-active',
          user_id: 'user-1',
          role: 'ADMIN',
          workspace: { id: 'ws-active' },
        }),
      },
      users: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ active_workspace_id: 'ws-active' }),
      },
    } as never);

    const guard = new WorkspaceRoleGuard(reflector, access);
    const { context, req } = createContext({ userId: 'user-1' });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.workspaceContext).toEqual({
      workspaceId: 'ws-active',
      role: 'ADMIN',
    });
  });
});
