/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { TrustBadgeService } from './trust-badge.service';

const ID = 'AbCdEfGhIjKlMnOpQrStUvWx';
const NOW = Date.now();

function setup(
  opts: {
    domain?: Record<string, unknown> | null;
    role?: 'OWNER' | 'VIEWER' | null;
    scan?: Record<string, unknown> | null;
  } = {},
) {
  const domain =
    opts.domain === null
      ? null
      : {
          id: 'd1',
          name: 'shop.example',
          user_id: 'u1',
          workspace_id: 'w1',
          verification_status: 'VERIFIED',
          badge_enabled: false,
          badge_public_id: null,
          ...opts.domain,
        };
  const scan =
    opts.scan === null
      ? null
      : {
          grade: 'A',
          score_total: 93,
          completed_at: new Date(NOW - 2 * 86_400_000),
          ...opts.scan,
        };
  const prisma = {
    domains: {
      findFirst: jest.fn().mockResolvedValue(domain),
      findMany: jest.fn().mockResolvedValue(domain ? [domain] : []),
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    scans: { findFirst: jest.fn().mockResolvedValue(scan) },
    audit_logs: { create: jest.fn().mockResolvedValue({}) },
  };
  const role = opts.role === undefined ? 'OWNER' : opts.role;
  const access = {
    getMembership: jest.fn().mockResolvedValue(role ? { role } : null),
    assertMembership: jest.fn().mockResolvedValue({ role: 'OWNER' }),
    getActiveWorkspaceId: jest.fn().mockResolvedValue('w1'),
    assertCanView: jest.fn(),
    assertCanOperate: jest.fn((m: { role: string }) => {
      if (m.role === 'VIEWER') throw new ForbiddenException();
    }),
  };
  const config = { get: jest.fn((k: string, d: string) => d) };
  const svc = new TrustBadgeService(
    prisma as unknown as PrismaService,
    config as unknown as ConfigService,
    access as unknown as WorkspaceAccessService,
  );
  return { svc, prisma, access };
}

describe('TrustBadgeService (owner side)', () => {
  it('enables a verified domain: assigns an id, writes audit log', async () => {
    const { svc, prisma } = setup();
    const state = await svc.setEnabled('u1', 'd1', true);
    expect(prisma.domains.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'd1', badge_public_id: null } }),
    );
    expect(prisma.domains.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: { badge_enabled: true },
    });
    expect(prisma.audit_logs.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'domain.trust_badge_enabled' }),
      }),
    );
    expect(state.enabled).toBe(true);
    expect(state.publicId).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
    expect(state.embedHtml).toContain(`/trust/${state.publicId}`);
    expect(state.embedHtml).toContain(
      `/api/public/badges/${state.publicId}/badge.svg`,
    );
  });

  it('rejects enabling an unverified domain', async () => {
    const { svc, prisma } = setup({
      domain: { verification_status: 'PENDING' },
    });
    await expect(svc.setEnabled('u1', 'd1', true)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.domains.update).not.toHaveBeenCalled();
  });

  it('returns 404 for a non-member and for deleted/missing domains (no existence leak)', async () => {
    await expect(
      setup({ role: null }).svc.getForOwner('u2', 'd1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      setup({ domain: null }).svc.getForOwner('u1', 'd1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('forbids viewers from enabling but lets them read', async () => {
    const { svc, prisma } = setup({ role: 'VIEWER' });
    await expect(svc.setEnabled('u1', 'd1', true)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.domains.update).not.toHaveBeenCalled();
    await expect(svc.getForOwner('u1', 'd1')).resolves.toMatchObject({
      domain: 'shop.example',
    });
  });

  it('enforces ownership for legacy domains without a workspace', async () => {
    const own = setup({ domain: { workspace_id: null, user_id: 'u1' } });
    await expect(own.svc.getForOwner('u1', 'd1')).resolves.toBeDefined();
    const other = setup({
      domain: { workspace_id: null, user_id: 'someone-else' },
    });
    await expect(other.svc.getForOwner('u1', 'd1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('disabling keeps the id (stable embed code) and audits', async () => {
    const { svc, prisma } = setup({
      domain: { badge_enabled: true, badge_public_id: ID },
    });
    const state = await svc.setEnabled('u1', 'd1', false);
    expect(prisma.domains.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: { badge_enabled: false },
    });
    expect(prisma.domains.updateMany).not.toHaveBeenCalled();
    expect(state.publicId).toBe(ID);
    expect(prisma.audit_logs.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'domain.trust_badge_disabled',
        }),
      }),
    );
  });
});

describe('TrustBadgeService (public side)', () => {
  const active = { domain: { badge_enabled: true, badge_public_id: ID } };

  it('returns domain, grade, score and scan date only', async () => {
    const { svc } = setup(active);
    const view = await svc.getPublicBadge(ID);
    expect(view).toMatchObject({
      domain: 'shop.example',
      grade: 'A',
      score: 93,
      freshness: 'current',
    });
    expect(Object.keys(view ?? {}).sort()).toEqual([
      'ageDays',
      'domain',
      'freshness',
      'grade',
      'scannedAt',
      'score',
    ]);
  });

  it('queries only enabled, verified, non-deleted domains and COMPLETE scans', async () => {
    const { svc, prisma } = setup(active);
    await svc.getPublicBadge(ID);
    expect(prisma.domains.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          badge_public_id: ID,
          badge_enabled: true,
          deleted_at: null,
          workspaces: { deleted_at: null },
          verification_status: 'VERIFIED',
        },
      }),
    );
    expect(prisma.scans.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: 'COMPLETE' }),
      }),
    );
  });

  it('returns null (same as unknown) for invalid id, missing domain and never-scanned domain', async () => {
    expect(await setup(active).svc.getPublicBadge('bad id!')).toBeNull();
    expect(await setup({ domain: null }).svc.getPublicBadge(ID)).toBeNull();
    expect(
      await setup({ ...active, scan: null }).svc.getPublicBadge(ID),
    ).toBeNull();
  });

  it('does not touch the database for malformed ids', async () => {
    const { svc, prisma } = setup(active);
    await svc.getPublicBadge('x');
    expect(prisma.domains.findFirst).not.toHaveBeenCalled();
  });

  it('applies the freshness policy to old scans', async () => {
    const old = { completed_at: new Date(NOW - 100 * 86_400_000) };
    const view = await setup({ ...active, scan: old }).svc.getPublicBadge(ID);
    expect(view).toMatchObject({
      freshness: 'expired',
      grade: null,
      score: null,
    });
  });
});
