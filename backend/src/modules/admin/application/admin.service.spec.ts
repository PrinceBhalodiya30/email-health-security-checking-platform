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
});
