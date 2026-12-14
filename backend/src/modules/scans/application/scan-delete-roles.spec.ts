import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { BasicRecommendationEngine } from '../../remediation/application/basic-recommendation.engine';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { ScanClaimService } from './scan-claim.service';

/**
 * A VIEWER must not delete workspace scans - including scans they created
 * themselves back when they were a MEMBER (or after being removed entirely).
 */
function build(opts: { role: string | null; scanOwner: string }) {
  const scan = {
    id: 'scan-1',
    user_id: opts.scanOwner,
    domain_id: 'dom-1',
    normalized_domain: 'shop.example',
    source: 'WEB',
    monitoring_domains: [],
    monitoring_history: [],
    monitoring_findings: [],
  };
  const noop = { updateMany: jest.fn().mockResolvedValue({ count: 0 }) };
  const del = jest.fn().mockResolvedValue({ id: 'scan-1' });
  const tx = {
    scans: { findUnique: jest.fn().mockResolvedValue(scan), delete: del },
    domains: { ...noop },
    report_domains: { ...noop },
    test_emails: { ...noop },
    service_jobs: { ...noop },
    alerts: { ...noop },
    audit_logs: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    domains: {
      findFirst: jest.fn().mockResolvedValue({ workspace_id: 'ws-1' }),
    },
    workspace_memberships: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          opts.role
            ? { role: opts.role, workspace_id: 'ws-1', workspace: {} }
            : null,
        ),
    },
  } as unknown as PrismaService;
  const service = new ScanClaimService(
    prisma,
    {
      get: jest.fn((_k: string, d?: unknown) => d),
    } as unknown as ConfigService,
    new BasicRecommendationEngine(),
    new WorkspaceAccessService(prisma),
  );
  return { service, del };
}

describe('deleteUserScan workspace roles', () => {
  it('refuses a VIEWER deleting a scan they created earlier as a member', async () => {
    const { service, del } = build({ role: 'VIEWER', scanOwner: 'user-1' });
    await expect(service.deleteUserScan('scan-1', 'user-1')).rejects.toThrow(
      ForbiddenException,
    );
    expect(del).not.toHaveBeenCalled();
  });

  it('refuses a user who was removed from the workspace', async () => {
    const { service, del } = build({ role: null, scanOwner: 'user-1' });
    await expect(service.deleteUserScan('scan-1', 'user-1')).rejects.toThrow(
      ForbiddenException,
    );
    expect(del).not.toHaveBeenCalled();
  });

  it('lets a MEMBER delete a scan they created', async () => {
    const { service, del } = build({ role: 'MEMBER', scanOwner: 'user-1' });
    await expect(service.deleteUserScan('scan-1', 'user-1')).resolves.toEqual({
      scanId: 'scan-1',
      deleted: true,
    });
    expect(del).toHaveBeenCalled();
  });

  it("needs ADMIN to delete a teammate's scan", async () => {
    const member = build({ role: 'MEMBER', scanOwner: 'someone-else' });
    await expect(
      member.service.deleteUserScan('scan-1', 'user-1'),
    ).rejects.toThrow(ForbiddenException);
    expect(member.del).not.toHaveBeenCalled();

    const admin = build({ role: 'ADMIN', scanOwner: 'someone-else' });
    await expect(
      admin.service.deleteUserScan('scan-1', 'user-1'),
    ).resolves.toMatchObject({ deleted: true });
  });
});
