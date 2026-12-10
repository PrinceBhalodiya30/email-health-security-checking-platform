import { NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { UsersService } from './users.service';

interface FindManySessionsArgs {
  where: {
    user_id: string;
    revoked_at: null;
    expires_at: { gt: Date };
  };
  orderBy: { created_at: 'desc' };
}

interface UpdateManySessionsArgs {
  where: { id: string; user_id: string; revoked_at: null };
  data: { revoked_at: Date };
}

describe('UsersService', () => {
  function createService() {
    const findFirstOrThrow = jest.fn<Promise<unknown>, [unknown]>();
    const updateUser = jest.fn<Promise<unknown>, [unknown]>();
    const findManySessions = jest.fn<
      Promise<unknown>,
      [FindManySessionsArgs]
    >();
    const updateManySessions = jest.fn<
      Promise<unknown>,
      [UpdateManySessionsArgs]
    >();
    const prisma = {
      users: {
        findFirstOrThrow,
        update: updateUser,
      },
      sessions: {
        findMany: findManySessions,
        updateMany: updateManySessions,
      },
    } as unknown as PrismaService;

    return {
      service: new UsersService(prisma),
      findFirstOrThrow,
      updateUser,
      findManySessions,
      updateManySessions,
    };
  }

  it('loads the active user profile by user ID', async () => {
    const { service, findFirstOrThrow } = createService();
    const user = { id: 'user-1', email: 'seller@example.com' };
    findFirstOrThrow.mockResolvedValue(user);

    await expect(service.getProfile('user-1')).resolves.toBe(user);
    expect(findFirstOrThrow).toHaveBeenCalledWith({
      where: { id: 'user-1', deleted_at: null },
    });
  });

  it('trims profile strings and preserves an explicit false marketing choice', async () => {
    const { service, updateUser } = createService();
    const updated = { id: 'user-1', name: 'Alex' };
    updateUser.mockResolvedValue(updated);

    await expect(
      service.updateProfile('user-1', {
        name: ' Alex ',
        companyName: ' Example Store ',
        marketingOptIn: false,
      }),
    ).resolves.toBe(updated);

    expect(updateUser).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: {
        name: 'Alex',
        company_name: 'Example Store',
        marketing_opt_in: false,
      },
    });
  });

  it('lists only active, unrevoked sessions newest first', async () => {
    const { service, findManySessions } = createService();
    findManySessions.mockResolvedValue([]);

    await expect(service.listActiveSessions('user-1')).resolves.toEqual([]);

    const query = findManySessions.mock.calls[0]?.[0];
    expect(query?.where.user_id).toBe('user-1');
    expect(query?.where.revoked_at).toBeNull();
    expect(query?.where.expires_at.gt).toBeInstanceOf(Date);
    expect(query?.orderBy).toEqual({ created_at: 'desc' });
  });

  it('revokes an owned active session and reports when none matched', async () => {
    const { service, updateManySessions } = createService();
    updateManySessions.mockResolvedValue({ count: 1 });

    await expect(
      service.revokeSession('user-1', 'session-1'),
    ).resolves.toBeUndefined();
    const update = updateManySessions.mock.calls[0]?.[0];
    expect(update?.where).toEqual({
      id: 'session-1',
      user_id: 'user-1',
      revoked_at: null,
    });
    expect(update?.data.revoked_at).toBeInstanceOf(Date);

    updateManySessions.mockResolvedValue({ count: 0 });
    await expect(service.revokeSession('user-1', 'session-2')).rejects.toThrow(
      new NotFoundException('Active session not found.'),
    );
  });

  it('requires explicit confirmation and soft-deletes account-owned access', async () => {
    const tx = {
      users: { update: jest.fn().mockResolvedValue({ id: 'user-1' }) },
      sessions: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
      domains: { updateMany: jest.fn().mockResolvedValue({ count: 3 }) },
      monitoring_domains: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      workspace_memberships: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
      workspaces: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      audit_logs: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    const prisma = {
      $transaction: jest.fn((callback: (client: typeof tx) => Promise<unknown>) =>
        callback(tx),
      ),
    } as unknown as PrismaService;
    const service = new UsersService(prisma);

    await expect(service.deleteAccount('user-1', false)).rejects.toThrow(
      'Account deletion requires explicit confirmation.',
    );
    await expect(service.deleteAccount('user-1', true)).resolves.toEqual(
      expect.objectContaining({ deleted: true, deletedAt: expect.any(String) }),
    );
    expect(tx.sessions.updateMany).toHaveBeenCalled();
    expect(tx.domains.updateMany).toHaveBeenCalled();
    expect(tx.workspace_memberships.deleteMany).toHaveBeenCalled();
  });
});
