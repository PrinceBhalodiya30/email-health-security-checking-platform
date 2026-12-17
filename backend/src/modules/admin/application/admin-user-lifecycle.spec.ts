/* eslint-disable @typescript-eslint/no-unsafe-assignment -- jest asymmetric matchers are typed any */
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { AdminService } from './admin.service';

function build() {
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    users: {
      findFirst: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    sessions: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    monitoring_domains: {
      updateMany: jest.fn().mockResolvedValue({ count: 3 }),
    },
    audit_logs: { create: jest.fn() },
  };
  const prisma = {
    users: { findFirst: jest.fn() },
    audit_logs: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  return {
    service: new AdminService(prisma as unknown as PrismaService),
    prisma,
    tx,
  };
}

describe('AdminService.suspendUser', () => {
  it('suspends, revokes sessions, pauses monitors and audits atomically', async () => {
    const { service, tx } = build();
    tx.users.findFirst.mockResolvedValue({
      id: 'u2',
      role: 'USER',
      status: 'ACTIVE',
    });
    const res = await service.suspendUser('u2', 'admin-1', ' abuse report ');
    expect(res).toEqual({
      userId: 'u2',
      status: 'SUSPENDED',
      sessionsRevoked: 2,
      monitorsPaused: 3,
    });
    expect(tx.users.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'SUSPENDED',
          suspended_reason: 'abuse report',
        }),
      }),
    );
    expect(tx.monitoring_domains.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          suspended_reason: 'USER_SUSPENDED',
          active: false,
        }),
      }),
    );
    expect(tx.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'admin.user_suspended',
        actor_user_id: 'admin-1',
      }),
    });
    expect(tx.$executeRaw).toHaveBeenCalled(); // advisory lock taken first
  });

  it('refuses to suspend yourself', async () => {
    const { service, prisma } = build();
    await expect(service.suspendUser('a', 'a', 'abuse report')).rejects.toThrow(
      BadRequestException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses to suspend the last active admin', async () => {
    const { service, tx } = build();
    tx.users.findFirst.mockResolvedValue({
      id: 'u2',
      role: 'ADMIN',
      status: 'ACTIVE',
    });
    tx.users.count.mockResolvedValue(1);
    await expect(
      service.suspendUser('u2', 'admin-1', 'abuse report'),
    ).rejects.toThrow('last active platform admin');
    expect(tx.users.update).not.toHaveBeenCalled();
    expect(tx.audit_logs.create).not.toHaveBeenCalled();
  });

  it('counts only ACTIVE admins and allows suspending an admin when another is active', async () => {
    const { service, tx } = build();
    tx.users.findFirst.mockResolvedValue({
      id: 'u2',
      role: 'ADMIN',
      status: 'ACTIVE',
    });
    tx.users.count.mockResolvedValue(2);
    await service.suspendUser('u2', 'admin-1', 'abuse report');
    expect(tx.users.count).toHaveBeenCalledWith({
      where: { deleted_at: null, role: 'ADMIN', status: 'ACTIVE' },
    });
  });

  it('404s for unknown users and 409s when already suspended', async () => {
    const { service, tx } = build();
    tx.users.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.suspendUser('x', 'admin-1', 'abuse report'),
    ).rejects.toThrow(NotFoundException);
    tx.users.findFirst.mockResolvedValueOnce({
      id: 'x',
      role: 'USER',
      status: 'SUSPENDED',
    });
    await expect(
      service.suspendUser('x', 'admin-1', 'abuse report'),
    ).rejects.toThrow(ConflictException);
  });
});

describe('AdminService.reactivateUser', () => {
  it('lifts the suspension, leaves monitors paused and audits', async () => {
    const { service, tx } = build();
    tx.users.updateMany.mockResolvedValue({ count: 1 });
    await expect(
      service.reactivateUser('u2', 'admin-1', 'appeal accepted'),
    ).resolves.toEqual({
      userId: 'u2',
      status: 'ACTIVE',
    });
    expect(tx.users.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'u2', deleted_at: null, status: 'SUSPENDED' },
        data: expect.objectContaining({ status: 'ACTIVE', suspended_at: null }),
      }),
    );
    expect(tx.monitoring_domains.updateMany).not.toHaveBeenCalled();
    expect(tx.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'admin.user_reactivated' }),
    });
  });

  it('409s for an active user and 404s for a missing one', async () => {
    const { service, tx } = build();
    tx.users.updateMany.mockResolvedValue({ count: 0 });
    tx.users.findFirst.mockResolvedValueOnce({ id: 'u2' });
    await expect(service.reactivateUser('u2', 'admin-1')).rejects.toThrow(
      ConflictException,
    );
    tx.users.findFirst.mockResolvedValueOnce(null);
    await expect(service.reactivateUser('nope', 'admin-1')).rejects.toThrow(
      NotFoundException,
    );
  });
});

describe('AdminService.deleteUser (admin erasure guards)', () => {
  it('refuses self-deletion and a mismatching confirmation email without touching data', async () => {
    const { service, prisma } = build();
    await expect(
      service.deleteUser('a', 'a', {
        reason: 'cleanup now',
        confirmEmail: 'a@x.com',
      }),
    ).rejects.toThrow(BadRequestException);
    prisma.users.findFirst.mockResolvedValue({
      id: 'u2',
      email: 'u2@example.com',
      role: 'USER',
    });
    await expect(
      service.deleteUser('u2', 'admin-1', {
        reason: 'cleanup now',
        confirmEmail: 'wrong@example.com',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('propagates the last-admin refusal from the erasure routine and writes no audit row', async () => {
    const { service, prisma, tx } = build();
    prisma.users.findFirst.mockResolvedValue({
      id: 'u2',
      email: 'u2@example.com',
      role: 'ADMIN',
    });
    // erasure reads the user inside the tx, then counts OTHER ACTIVE admins
    tx.users.findFirst.mockResolvedValue({
      id: 'u2',
      email: 'u2@example.com',
      role: 'ADMIN',
    });
    tx.users.count.mockResolvedValue(0);
    await expect(
      service.deleteUser('u2', 'admin-1', {
        reason: 'cleanup now',
        confirmEmail: 'U2@example.com',
      }),
    ).rejects.toThrow(ConflictException);
    expect(tx.users.count).toHaveBeenCalledWith({
      where: {
        role: 'ADMIN',
        deleted_at: null,
        status: 'ACTIVE',
        id: { not: 'u2' },
      },
    });
    expect(tx.audit_logs.create).not.toHaveBeenCalled();
  });
});

describe('AdminService.listAuditLogs', () => {
  it('redacts secrets and emails in before/after and caches filter options', async () => {
    const { service, prisma } = build();
    prisma.audit_logs.findMany.mockImplementation(
      (args: { select?: { action?: boolean } }) =>
        args.select?.action && !('before' in (args.select ?? {}))
          ? Promise.resolve([{ action: 'auth.login' }])
          : args.select &&
              'entity_type' in args.select &&
              !('before' in args.select)
            ? Promise.resolve([{ entity_type: 'session' }])
            : Promise.resolve([
                {
                  id: 'a1',
                  action: 'x',
                  entity_type: 'user',
                  entity_id: 'u1',
                  before: null,
                  after: {
                    webhookUrl: 'https://hooks.slack.com/T/B/secret',
                    note: 'mail bob@example.com',
                  },
                  created_at: new Date(),
                  users: { email: 'admin@example.com' },
                },
              ]),
    );
    const first = await service.listAuditLogs(1, 25);
    expect(first.items[0].after).toEqual({
      webhookUrl: '[REDACTED]',
      note: 'mail b***@example.com',
    });
    expect(first.availableActions).toEqual(
      expect.arrayContaining(['admin.user_suspended', 'auth.login']),
    );
    const callsAfterFirst = prisma.audit_logs.findMany.mock.calls.length;
    await service.listAuditLogs(1, 25);
    // second call: 1 list query only; the distinct lookups are served from cache
    expect(prisma.audit_logs.findMany.mock.calls.length - callsAfterFirst).toBe(
      1,
    );
  });
});

describe('AdminService.listUsers accountStatus filter', () => {
  function buildList() {
    const prisma = {
      users: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    return {
      service: new AdminService(prisma as unknown as PrismaService),
      prisma,
    };
  }

  it('filters rows and the total count by status', async () => {
    const { service, prisma } = buildList();
    await service.listUsers(2, 10, undefined, undefined, {
      accountStatus: 'SUSPENDED',
    });
    const where = { deleted_at: null, status: 'SUSPENDED' };
    expect(prisma.users.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where, skip: 10, take: 10 }),
    );
    expect(prisma.users.count).toHaveBeenCalledWith({ where });
  });

  it('adds no status condition when omitted', async () => {
    const { service, prisma } = buildList();
    await service.listUsers();
    expect(prisma.users.count).toHaveBeenCalledWith({
      where: { deleted_at: null },
    });
  });
});
