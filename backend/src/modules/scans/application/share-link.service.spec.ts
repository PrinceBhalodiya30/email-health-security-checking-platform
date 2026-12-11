import {
  ForbiddenException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { ScanClaimService } from './scan-claim.service';
import { SHARE_LINK_MAX_DAYS, ShareLinkService } from './share-link.service';

const DAY = 86_400_000;
const T0 = new Date('2026-12-01T10:00:00.000Z');

function make(
  opts: {
    owner?: boolean;
    viewer?: boolean;
    secret?: string;
    status?: string;
  } = {},
) {
  const audit: Array<{ action: string; entity_id: string; created_at: Date }> =
    [];
  const prisma = {
    audit_logs: {
      create: jest.fn(
        ({ data }: { data: { action: string; entity_id: string } }) => {
          audit.push({ ...data, created_at: new Date() });
          return Promise.resolve({});
        },
      ),
      findFirst: jest.fn(
        ({
          where,
        }: {
          where: {
            action: string;
            entity_id: string;
            created_at: { gte: Date };
          };
        }) =>
          Promise.resolve(
            audit.find(
              (a) =>
                a.action === where.action &&
                a.entity_id === where.entity_id &&
                a.created_at >= where.created_at.gte,
            ) ?? null,
          ),
      ),
    },
  } as unknown as PrismaService;
  const claim = {
    getAuthenticatedScanReport: jest.fn(() =>
      opts.owner === false
        ? Promise.reject(new ForbiddenException('nope'))
        : Promise.resolve({
            scanId: 'scan-1',
            status: opts.status ?? 'COMPLETE',
          }),
    ),
    getReportForSharedScan: jest.fn((id: string) =>
      Promise.resolve({ scanId: id, status: 'COMPLETE' }),
    ),
  } as unknown as ScanClaimService;
  const workspace = {
    getActiveWorkspaceId: jest.fn().mockResolvedValue('w1'),
    ensurePersonalWorkspace: jest.fn().mockResolvedValue('w1'),
    assertMembership: jest
      .fn()
      .mockResolvedValue({ role: opts.viewer ? 'VIEWER' : 'MEMBER' }),
    assertCanOperate: jest.fn(() => {
      if (opts.viewer) throw new ForbiddenException('viewer');
    }),
  } as unknown as WorkspaceAccessService;
  const config = new ConfigService({
    NODE_ENV: 'development',
    IP_HASH_SECRET:
      opts.secret ?? 'a-test-secret-of-sufficient-length-1234567890',
  });
  return {
    service: new ShareLinkService(prisma, config, claim, workspace),
    audit,
    claim,
  };
}

describe('ShareLinkService', () => {
  it('creates a link that works for 30 days and then stops', async () => {
    const { service, claim } = make();
    const link = await service.createShareLink('scan-1', 'u1', 30, T0);
    expect(link.expiresInDays).toBe(30);
    expect(link.expiresAt).toBe(
      new Date(T0.getTime() + 30 * DAY).toISOString(),
    );
    expect(link.path).toBe(`/shared/${link.token}`);

    // Day 29: valid.
    await expect(
      service.getSharedReport(link.token, new Date(T0.getTime() + 29 * DAY)),
    ).resolves.toMatchObject({ scanId: 'scan-1' });
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(claim.getReportForSharedScan).toHaveBeenCalledWith('scan-1');
    // Exactly at expiry and after: 410 Gone.
    await expect(
      service.getSharedReport(link.token, new Date(T0.getTime() + 30 * DAY)),
    ).rejects.toBeInstanceOf(GoneException);
    await expect(
      service.getSharedReport(link.token, new Date(T0.getTime() + 31 * DAY)),
    ).rejects.toBeInstanceOf(GoneException);
  });

  it('caps requested lifetime at 30 days and floors at 1 day', async () => {
    const { service } = make();
    expect(
      (await service.createShareLink('scan-1', 'u1', 365, T0)).expiresInDays,
    ).toBe(SHARE_LINK_MAX_DAYS);
    expect(
      (await service.createShareLink('scan-1', 'u1', 0, T0)).expiresInDays,
    ).toBe(1);
  });

  it('rejects tampered, re-targeted and garbage tokens with 404', async () => {
    const { service } = make();
    const { token } = await service.createShareLink('scan-1', 'u1', 30, T0);
    const [body, mac] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({
        v: 1,
        s: 'someone-elses-scan',
        i: T0.getTime(),
        e: T0.getTime() + 999 * DAY,
      }),
    ).toString('base64url');
    for (const bad of [
      `${forged}.${mac}`, // payload swapped, signature reused
      `${body}.${mac.slice(0, -2)}AA`, // signature altered
      body, // no signature
      'not-a-token',
      '',
      `${body}.${mac}.extra`,
      'x'.repeat(2000),
    ]) {
      await expect(service.getSharedReport(bad, T0)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    }
  });

  it('rejects a token signed with a different server secret', async () => {
    const a = make({ secret: 'secret-A-secret-A-secret-A-secret-A-xx' });
    const b = make({ secret: 'secret-B-secret-B-secret-B-secret-B-xx' });
    const { token } = await a.service.createShareLink('scan-1', 'u1', 30, T0);
    await expect(b.service.getSharedReport(token, T0)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('revocation kills earlier links but not links issued afterwards', async () => {
    const { service } = make();
    const before = await service.createShareLink(
      'scan-1',
      'u1',
      30,
      new Date(Date.now() - 5000),
    );
    await service.revokeShareLinks('scan-1', 'u1');
    const after = await service.createShareLink(
      'scan-1',
      'u1',
      30,
      new Date(Date.now() + 1000),
    );
    await expect(
      service.getSharedReport(before.token, new Date()),
    ).rejects.toBeInstanceOf(GoneException);
    await expect(
      service.getSharedReport(after.token, new Date()),
    ).resolves.toBeDefined();
  });

  it('requires ownership and write access to create or revoke', async () => {
    const stranger = make({ owner: false });
    await expect(
      stranger.service.createShareLink('scan-1', 'x'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      stranger.service.revokeShareLinks('scan-1', 'x'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const viewer = make({ viewer: true });
    await expect(
      viewer.service.createShareLink('scan-1', 'v'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(viewer.audit).toHaveLength(0);
  });

  it('refuses to share a report that is still running', async () => {
    const { service } = make({ status: 'RUNNING' });
    await expect(
      service.createShareLink('scan-1', 'u1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
