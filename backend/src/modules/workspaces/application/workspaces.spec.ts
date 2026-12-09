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
});
