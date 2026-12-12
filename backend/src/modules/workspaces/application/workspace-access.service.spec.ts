import { ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { WorkspaceAccessService } from './workspace-access.service';

function build(role: string | null, domainWorkspace: string | null = 'ws-1') {
  const prisma = {
    domains: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          domainWorkspace ? { workspace_id: domainWorkspace } : null,
        ),
    },
    workspace_memberships: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          role ? { role, workspace_id: 'ws-1', workspace: {} } : null,
        ),
    },
  } as unknown as PrismaService;
  return new WorkspaceAccessService(prisma);
}

describe('WorkspaceAccessService scan/domain access', () => {
  const scan = { user_id: 'owner', domain_id: 'd1' };

  it('lets any workspace member view a teammate scan', async () => {
    await expect(
      build('VIEWER').assertScanAccess(scan, 'viewer', 'view'),
    ).resolves.toBeUndefined();
  });

  it('requires operate rights for mutations', async () => {
    await expect(
      build('VIEWER').assertScanAccess(scan, 'viewer', 'operate'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      build('MEMBER').assertScanAccess(scan, 'member', 'operate'),
    ).resolves.toBeUndefined();
  });

  it('requires admin rights for admin-level actions', async () => {
    await expect(
      build('MEMBER').assertScanAccess(scan, 'member', 'admin'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      build('ADMIN').assertScanAccess(scan, 'admin', 'admin'),
    ).resolves.toBeUndefined();
  });

  it('rejects non-members of the domain workspace', async () => {
    await expect(
      build(null).assertScanAccess(scan, 'outsider', 'view'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('keeps unlinked scans private to the claimer', async () => {
    const unlinked = { user_id: 'owner', domain_id: null };
    await expect(
      build('OWNER').assertScanAccess(unlinked, 'owner', 'view'),
    ).resolves.toBeUndefined();
    await expect(
      build('OWNER').assertScanAccess(unlinked, 'teammate', 'view'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('resolves the domain workspace for members even if another is active', async () => {
    await expect(
      build('MEMBER').getWorkspaceIdForDomain('u', 'd1'),
    ).resolves.toBe('ws-1');
  });
});
