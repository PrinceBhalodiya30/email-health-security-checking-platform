import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { BasicRecommendationEngine } from '../../remediation/application/basic-recommendation.engine';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { ListScanHistoryQueryDto } from '../presentation/dto/scans.dto';
import { ScanClaimService } from './scan-claim.service';

function build(
  workspaceType: 'PERSONAL' | 'CLIENT',
  role = 'OWNER',
  rows: unknown[] = [],
) {
  const findMany = jest.fn().mockResolvedValue(rows);
  const prisma = {
    scans: { findMany, count: jest.fn().mockResolvedValue(0) },
    domains: { findMany: jest.fn().mockResolvedValue([]) },
  } as unknown as PrismaService;
  const access = {
    getActiveWorkspaceId: jest.fn().mockResolvedValue('ws-1'),
    assertMembership: jest.fn().mockResolvedValue({
      role,
      workspace: { workspace_type: workspaceType },
    }),
  } as unknown as WorkspaceAccessService;
  const service = new ScanClaimService(
    prisma,
    {
      get: jest.fn((_k: string, d?: unknown) => d),
    } as unknown as ConfigService,
    new BasicRecommendationEngine(),
    access,
  );
  return { service, findMany };
}

const query = { page: 1, limit: 20 } as ListScanHistoryQueryDto;

describe('scan history workspace scope', () => {
  it("shows the user's unlinked scans only in the PERSONAL workspace", async () => {
    const personal = build('PERSONAL');
    await personal.service.listUserScans('user-1', query);
    const where = (
      personal.findMany.mock.calls.at(-1) as [{ where: { OR: unknown[] } }]
    )[0].where;
    expect(where.OR).toContainEqual({ domain_id: null, user_id: 'user-1' });
  });

  it("shows only the client's own domains in a CLIENT workspace", async () => {
    const client = build('CLIENT');
    await client.service.listUserScans('user-1', query);
    const where = (
      client.findMany.mock.calls.at(-1) as [{ where: { OR: unknown[] } }]
    )[0].where;
    expect(where.OR).toEqual([
      {
        domains_scans_domain_idTodomains: {
          workspace_id: 'ws-1',
          deleted_at: null,
        },
      },
    ]);
  });
});

describe('scan history canDelete follows the caller role', () => {
  const row = (over: Record<string, unknown>) => ({
    id: 's1',
    user_id: 'user-1',
    normalized_domain: 'shop.example',
    domain_id: 'dom-1',
    source: 'WEB',
    status: 'COMPLETE',
    score_total: 80,
    score_delivery: 80,
    score_security: 80,
    grade: 'B',
    created_at: new Date(),
    completed_at: null,
    monitoring_domains: [],
    monitoring_history: [],
    ...over,
  });
  const canDelete = async (role: string, over: Record<string, unknown>) => {
    const { service } = build('CLIENT', role, [row(over)]);
    const res = await service.listUserScans('user-1', query);
    return res.items[0].canDelete;
  };

  it('is false for a VIEWER, even on a scan they created earlier', async () => {
    expect(await canDelete('VIEWER', {})).toBe(false);
  });
  it("lets a MEMBER delete their own scan but not a teammate's", async () => {
    expect(await canDelete('MEMBER', {})).toBe(true);
    expect(await canDelete('MEMBER', { user_id: 'other' })).toBe(false);
  });
  it("lets an ADMIN delete a teammate's scan", async () => {
    expect(await canDelete('ADMIN', { user_id: 'other' })).toBe(true);
  });
  it('stays false for monitoring scans whatever the role', async () => {
    expect(await canDelete('OWNER', { source: 'MONITOR' })).toBe(false);
  });
});
