import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { WorkspaceAccessService } from './workspace-access.service';
import { WorkspacesService } from './workspaces.service';

function makeAccess(prisma: PrismaService) {
  return new WorkspaceAccessService(prisma);
}

describe('Workspace P1 authorization', () => {
  it('allows OWNER, ADMIN and MEMBER to operate, while VIEWER remains read-only', () => {
    const prisma = {} as unknown as PrismaService;
    const access = makeAccess(prisma);
    for (const role of ['OWNER', 'ADMIN', 'MEMBER'] as const) {
      expect(() =>
        access.assertCanOperate({ role }),
      ).not.toThrow();
    }
    expect(() =>
      access.assertCanOperate({ role: 'VIEWER' }),
    ).toThrow(ForbiddenException);
  });
  it('rejects workspace actions for a VIEWER', async () => {
    const prisma = {
      workspace_memberships: {
        findFirst: jest.fn().mockResolvedValue({
          role: 'VIEWER',
          workspace_id: 'ws-1',
          workspace: { id: 'ws-1', deleted_at: null },
        }),
      },
    } as unknown as PrismaService;
    const access = makeAccess(prisma);
    const membership = await access.assertMembership('user-1', 'ws-1');
    expect(() => access.assertRoles(membership, ['OWNER', 'ADMIN']))
      .toThrow(ForbiddenException);
  });

  it('protects the workspace OWNER from removal', async () => {
    const actorMembership = {
      role: 'ADMIN',
      workspace_id: 'ws-1',
      workspace: { id: 'ws-1', deleted_at: null },
    };
    const targetMembership = { id: 'member-owner', role: 'OWNER' };
    const prisma = {
      workspace_memberships: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(actorMembership)
          .mockResolvedValueOnce(targetMembership),
      },
    } as unknown as PrismaService;
    const access = makeAccess(prisma);
    const queue = { add: jest.fn() };
    const config = { get: jest.fn((_key: string, fallback: unknown) => fallback) };
    const service = new WorkspacesService(
      prisma,
      access,
      config as never,
      queue as never,
    );

    await expect(
      service.removeMember('admin-1', 'ws-1', 'owner-1'),
    ).rejects.toThrow(ConflictException);
  });

  it('refuses an invitation accepted by a different email', async () => {
    const now = new Date();
    const invitation = {
      id: 'invite-1',
      workspace_id: 'ws-1',
      invited_email: 'invited@example.com',
      role: 'MEMBER',
      status: 'PENDING',
      expires_at: new Date(now.getTime() + 60_000),
      workspace: { id: 'ws-1', name: 'Client One' },
    };
    const tx = {
      workspace_invitations: {
        findUnique: jest.fn().mockResolvedValue(invitation),
        update: jest.fn(),
      },
      users: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'user-1',
          email: 'different@example.com',
        }),
      },
    };
    const prisma = {
      $transaction: jest.fn((callback: (client: typeof tx) => Promise<unknown>) =>
        callback(tx),
      ),
    } as unknown as PrismaService;
    const access = makeAccess(prisma);
    const queue = { add: jest.fn() };
    const config = { get: jest.fn((_key: string, fallback: unknown) => fallback) };
    const service = new WorkspacesService(
      prisma,
      access,
      config as never,
      queue as never,
    );

    await expect(
      service.acceptInvitation('user-1', 'secure-token'),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects an unknown workspace by returning 404', async () => {
    const prisma = {
      workspace_memberships: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    } as unknown as PrismaService;
    const access = makeAccess(prisma);
    await expect(access.assertMembership('user-1', 'missing'))
      .rejects.toThrow(NotFoundException);
  });

  it('returns alreadyMember=true idempotently when re-opening an accepted invite as a member', async () => {
    const now = new Date();
    const invitation = {
      id: 'invite-1',
      workspace_id: 'ws-1',
      invited_email: 'invited@example.com',
      role: 'VIEWER',
      status: 'ACCEPTED',
      expires_at: new Date(now.getTime() + 60_000),
      workspace: { id: 'ws-1', name: 'Client One' },
    };
    const tx = {
      workspace_invitations: {
        findUnique: jest.fn().mockResolvedValue(invitation),
      },
      users: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'user-1',
          email: 'invited@example.com',
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      workspace_memberships: {
        findUnique: jest.fn().mockResolvedValue({
          workspace_id: 'ws-1',
          user_id: 'user-1',
          role: 'VIEWER',
        }),
      },
    };
    const prisma = {
      $transaction: jest.fn((callback: (client: typeof tx) => Promise<unknown>) =>
        callback(tx),
      ),
    } as unknown as PrismaService;
    const service = new WorkspacesService(
      prisma,
      makeAccess(prisma),
      { get: jest.fn((_k: string, f: unknown) => f) } as never,
      { add: jest.fn() } as never,
    );

    await expect(
      service.acceptInvitation('user-1', 'secure-token'),
    ).resolves.toEqual({
      workspaceId: 'ws-1',
      workspaceName: 'Client One',
      role: 'VIEWER',
      alreadyMember: true,
    });
  });

  it('rejects an expired invitation and marks it EXPIRED', async () => {
    const now = new Date();
    const invitation = {
      id: 'invite-exp',
      workspace_id: 'ws-1',
      invited_email: 'invited@example.com',
      role: 'MEMBER',
      status: 'PENDING',
      expires_at: new Date(now.getTime() - 60_000),
      workspace: { id: 'ws-1', name: 'Client One' },
    };
    const updateMock = jest.fn().mockResolvedValue({});
    const tx = {
      workspace_invitations: {
        findUnique: jest.fn().mockResolvedValue(invitation),
        update: updateMock,
      },
      users: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'user-1',
          email: 'invited@example.com',
        }),
      },
    };
    const prisma = {
      $transaction: jest.fn((callback: (client: typeof tx) => Promise<unknown>) =>
        callback(tx),
      ),
    } as unknown as PrismaService;
    const service = new WorkspacesService(
      prisma,
      makeAccess(prisma),
      { get: jest.fn((_k: string, f: unknown) => f) } as never,
      { add: jest.fn() } as never,
    );

    await expect(
      service.acceptInvitation('user-1', 'expired-token'),
    ).rejects.toThrow('This invitation has expired.');
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'invite-exp' },
        data: expect.objectContaining({ status: 'EXPIRED' }),
      }),
    );
  });
});
