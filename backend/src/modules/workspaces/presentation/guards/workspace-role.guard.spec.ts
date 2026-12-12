import 'reflect-metadata';
import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { WorkspaceAccessService } from '../../application/workspace-access.service';
import { WorkspacesController } from '../workspaces.controller';
import {
  WORKSPACE_ROLES_KEY,
  WorkspaceRoleGuard,
} from './workspace-role.guard';

const WS_A = '11111111-1111-4111-8111-111111111111';
const WS_B = '22222222-2222-4222-8222-222222222222';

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
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    return { context, req };
  };

  const reflectorWith = (roles: string[] | undefined) =>
    ({
      getAllAndOverride: jest.fn().mockReturnValue(roles),
    }) as unknown as Reflector;

  const accessWithMembership = (
    membership: { role: string; workspace_id: string } | null,
    activeWorkspaceId: string | null = null,
  ) =>
    new WorkspaceAccessService({
      workspace_memberships: {
        findFirst: jest.fn().mockResolvedValue(membership),
      },
      users: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ active_workspace_id: activeWorkspaceId }),
      },
    } as never);

  it('fails closed: a route using the guard without @RequireWorkspaceRole is forbidden, never allowed', async () => {
    const guard = new WorkspaceRoleGuard(
      reflectorWith(undefined),
      accessWithMembership({ role: 'OWNER', workspace_id: WS_A }),
    );
    const { context } = createContext({
      userId: 'user-1',
      params: { workspaceId: WS_A },
    });
    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('fails closed on an empty role list', async () => {
    const guard = new WorkspaceRoleGuard(
      reflectorWith([]),
      accessWithMembership({ role: 'OWNER', workspace_id: WS_A }),
    );
    const { context } = createContext({ userId: 'user-1' });
    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('rejects unauthenticated requests', async () => {
    const guard = new WorkspaceRoleGuard(
      reflectorWith(['OWNER']),
      accessWithMembership(null),
    );
    const { context } = createContext({});
    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects a malformed workspace id before touching the database', async () => {
    const access = accessWithMembership({ role: 'OWNER', workspace_id: WS_A });
    const spy = jest.spyOn(access, 'assertMembership');
    const guard = new WorkspaceRoleGuard(reflectorWith(['OWNER']), access);
    const { context } = createContext({
      userId: 'user-1',
      headers: { 'x-workspace-id': "ws'; drop table" },
    });
    await expect(guard.canActivate(context)).rejects.toThrow(
      BadRequestException,
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it('blocks a VIEWER when a write role is required (header workspace)', async () => {
    const guard = new WorkspaceRoleGuard(
      reflectorWith(['OWNER', 'ADMIN', 'MEMBER']),
      accessWithMembership({ role: 'VIEWER', workspace_id: WS_A }),
    );
    const { context } = createContext({
      userId: 'user-1',
      headers: { 'x-workspace-id': WS_A },
    });
    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('hides workspaces the caller does not belong to (cross-workspace access is 404)', async () => {
    const guard = new WorkspaceRoleGuard(
      reflectorWith(['OWNER', 'ADMIN']),
      accessWithMembership(null),
    );
    const { context } = createContext({
      userId: 'outsider',
      params: { workspaceId: WS_B },
    });
    await expect(guard.canActivate(context)).rejects.toThrow(NotFoundException);
  });

  it('prefers the route param over a spoofed X-Workspace-Id header', async () => {
    const access = accessWithMembership({ role: 'ADMIN', workspace_id: WS_A });
    const spy = jest.spyOn(access, 'assertMembership');
    const guard = new WorkspaceRoleGuard(
      reflectorWith(['OWNER', 'ADMIN']),
      access,
    );
    const { context } = createContext({
      userId: 'user-1',
      params: { workspaceId: WS_A },
      headers: { 'x-workspace-id': WS_B },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(spy).toHaveBeenCalledWith('user-1', WS_A);
  });

  it('falls back to active_workspace_id and attaches workspaceContext on success', async () => {
    const guard = new WorkspaceRoleGuard(
      reflectorWith(['OWNER', 'ADMIN']),
      accessWithMembership({ role: 'ADMIN', workspace_id: WS_A }, WS_A),
    );
    const { context, req } = createContext({ userId: 'user-1' });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.workspaceContext).toEqual({ workspaceId: WS_A, role: 'ADMIN' });
  });

  it('is applied only where roles are declared: every guarded WorkspacesController route has @RequireWorkspaceRole', () => {
    const proto = WorkspacesController.prototype as unknown as Record<
      string,
      unknown
    >;
    const guarded = Object.getOwnPropertyNames(proto).filter((name) => {
      const handler = proto[name];
      if (typeof handler !== 'function' || name === 'constructor') return false;
      const guards = (Reflect.getMetadata('__guards__', handler) ??
        []) as unknown[];
      return guards.includes(WorkspaceRoleGuard);
    });
    expect(guarded.length).toBeGreaterThan(0);
    for (const name of guarded) {
      const roles = Reflect.getMetadata(
        WORKSPACE_ROLES_KEY,
        proto[name] as object,
      ) as string[] | undefined;
      expect({ route: name, roles: roles?.length ?? 0 }).toEqual({
        route: name,
        roles: expect.any(Number) as number,
      });
      expect(roles?.length ?? 0).toBeGreaterThan(0);
    }
  });
});
