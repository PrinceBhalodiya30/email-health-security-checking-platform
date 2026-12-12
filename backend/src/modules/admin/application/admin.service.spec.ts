import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { AdminService } from './admin.service';

describe('AdminService', () => {
  const createMockPrisma = () => ({
    users: {
      count: jest.fn().mockResolvedValue(5),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    domains: {
      count: jest.fn().mockResolvedValue(4),
    },
    scans: {
      count: jest.fn().mockResolvedValue(12),
      findMany: jest.fn().mockResolvedValue([]),
    },
    monitoring_domains: {
      count: jest.fn().mockResolvedValue(2),
    },
    alerts: {
      count: jest.fn().mockResolvedValue(1),
    },
    audit_logs: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
    },
    $transaction: jest.fn(),
  });

  it('returns overview counts using verified_at (not is_verified)', async () => {
    const prisma = createMockPrisma();
    const service = new AdminService(prisma as unknown as PrismaService);

    const overview = await service.getOverview();

    expect(overview).toEqual({
      totalUsers: 5,
      totalDomains: 4,
      verifiedDomains: 4,
      totalScans: 12,
      activeMonitors: 2,
      pendingAlerts: 1,
    });
    expect(prisma.domains.count).toHaveBeenCalledWith({
      where: { deleted_at: null, verified_at: { not: null } },
    });
  });

  it('prevents an admin from demoting their own account', async () => {
    const prisma = createMockPrisma();
    const service = new AdminService(prisma as unknown as PrismaService);

    await expect(
      service.updateUserRole('admin-1', 'USER', 'admin-1'),
    ).rejects.toThrow(BadRequestException);
  });

  it('refuses to promote a user whose email is unverified', async () => {
    const prisma = createMockPrisma();
    prisma.users.findFirst.mockResolvedValue({
      id: 'user-2',
      role: 'USER',
      email_verified_at: null,
    });
    const service = new AdminService(prisma as unknown as PrismaService);

    await expect(
      service.updateUserRole('user-2', 'ADMIN', 'admin-1'),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('filters scans by domain, status, and scope', async () => {
    const prisma = createMockPrisma();
    prisma.scans.findMany.mockResolvedValue([
      {
        id: 'scan-1',
        normalized_domain: 'shop.example.com',
        status: 'COMPLETE',
        score_total: 92,
        grade: 'A',
        user_id: null,
        failure_reason: null,
        created_at: new Date('2026-12-03T10:00:00Z'),
        users: null,
      },
    ]);
    prisma.scans.count.mockResolvedValue(1);

    const service = new AdminService(prisma as unknown as PrismaService);
    const result = await service.listScans(
      1,
      20,
      'shop',
      'COMPLETE',
      'anonymous',
    );

    expect(result.items[0]).toMatchObject({
      scanId: 'scan-1',
      domain: 'shop.example.com',
      isAnonymous: true,
    });
    const findArgs = (
      prisma.scans.findMany.mock.calls as Array<
        [{ where?: { status?: string; user_id?: string | null } }]
      >
    )[0][0];
    expect(findArgs.where?.status).toBe('COMPLETE');
    expect(findArgs.where?.user_id).toBeNull();
  });

  it('re-checks the admin count inside the locked transaction (last-admin race)', async () => {
    const prisma = createMockPrisma();
    prisma.users.findFirst.mockResolvedValue({
      id: 'admin-2',
      role: 'ADMIN',
      email_verified_at: new Date(),
    });
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      users: {
        findFirst: jest.fn().mockResolvedValue({ role: 'ADMIN' }),
        // Another admin was demoted concurrently: only one admin remains.
        count: jest.fn().mockResolvedValue(1),
        update: jest.fn(),
      },
      audit_logs: { create: jest.fn() },
    };
    prisma.$transaction.mockImplementation(
      (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    );
    const service = new AdminService(prisma as unknown as PrismaService);

    await expect(
      service.updateUserRole('admin-2', 'USER', 'admin-1'),
    ).rejects.toThrow('Cannot remove the last platform admin.');
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.users.update).not.toHaveBeenCalled();
    expect(tx.audit_logs.create).not.toHaveBeenCalled();
  });

  it('demotes an admin and audits it when another admin remains', async () => {
    const prisma = createMockPrisma();
    prisma.users.findFirst.mockResolvedValue({
      id: 'admin-2',
      role: 'ADMIN',
      email_verified_at: new Date(),
    });
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      users: {
        findFirst: jest.fn().mockResolvedValue({ role: 'ADMIN' }),
        count: jest.fn().mockResolvedValue(2),
        update: jest
          .fn()
          .mockResolvedValue({ id: 'admin-2', email: 'a@b.c', role: 'USER' }),
      },
      audit_logs: { create: jest.fn() },
    };
    prisma.$transaction.mockImplementation(
      (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    );
    const service = new AdminService(prisma as unknown as PrismaService);

    const result = await service.updateUserRole('admin-2', 'USER', 'admin-1');

    expect(result.role).toBe('USER');
    expect(tx.audit_logs.create).toHaveBeenCalledTimes(1);
  });
});
