import { NotFoundException } from '@nestjs/common';
import { MonitoringService } from './monitoring.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';

const at = (iso: string) => new Date(iso);

function build(rows: unknown[], membership: 'ok' | 'none' = 'ok') {
  const findMany = jest.fn().mockResolvedValue(rows);
  const prisma = {
    monitoring_domains: { findMany },
  } as unknown as PrismaService;
  const access = {
    assertMembership:
      membership === 'ok'
        ? jest.fn().mockResolvedValue({ role: 'VIEWER' })
        : jest.fn().mockRejectedValue(new NotFoundException()),
    assertCanView: jest.fn(),
  } as unknown as WorkspaceAccessService;
  const service = new MonitoringService(
    prisma,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    undefined,
    undefined,
    access,
    undefined,
  );
  return { service, findMany };
}

describe('getWorkspaceMonitoringSummary', () => {
  it('summarises counts, the earliest next check and the latest check', async () => {
    const { service, findMany } = build([
      {
        domain_id: 'd1',
        name: 'a.example',
        status: 'ACTIVE',
        active: true,
        current_grade: 'A',
        last_scanned_at: at('2026-12-01T10:00:00Z'),
        next_scan_at: at('2026-12-03T10:00:00Z'),
      },
      {
        domain_id: 'd2',
        name: 'b.example',
        status: 'ACTIVE',
        active: true,
        current_grade: 'C',
        last_scanned_at: at('2026-12-02T10:00:00Z'),
        next_scan_at: at('2026-12-02T20:00:00Z'),
      },
      {
        domain_id: 'd3',
        name: 'c.example',
        status: 'PAUSED',
        active: false,
        current_grade: null,
        last_scanned_at: null,
        next_scan_at: at('2026-12-01T00:00:00Z'),
      },
      {
        domain_id: 'd4',
        name: 'd.example',
        status: 'FAILED',
        active: true,
        current_grade: null,
        last_scanned_at: null,
        next_scan_at: null,
      },
    ]);

    const out = await service.getWorkspaceMonitoringSummary('u1', 'ws-1');

    expect(out).toMatchObject({
      monitoredDomains: 4,
      activeDomains: 2,
      pausedDomains: 1,
      needsAttentionDomains: 1,
      // The paused monitor's old date must not count as "next".
      nextCheckAt: '2026-12-02T20:00:00.000Z',
      lastCheckedAt: '2026-12-02T10:00:00.000Z',
    });
    expect(out.domains).toHaveLength(4);
    expect(findMany.mock.calls[0]).toBeDefined();
  });

  it('scopes the query to the workspace and live domains, excluding inactive monitors', async () => {
    const { service, findMany } = build([]);
    await service.getWorkspaceMonitoringSummary('u1', 'ws-9');
    const arg = findMany.mock.calls[0][0] as { where: unknown };
    expect(arg.where).toEqual({
      status: { not: 'INACTIVE' },
      domains_monitoring_domains_domain_idTodomains: {
        workspace_id: 'ws-9',
        deleted_at: null,
      },
    });
  });

  it('returns an empty summary for a workspace with no monitors', async () => {
    const { service } = build([]);
    expect(await service.getWorkspaceMonitoringSummary('u1', 'ws-1')).toEqual({
      monitoredDomains: 0,
      activeDomains: 0,
      pausedDomains: 0,
      needsAttentionDomains: 0,
      nextCheckAt: null,
      lastCheckedAt: null,
      domains: [],
    });
  });

  it('does not reveal workspaces the caller does not belong to', async () => {
    const { service, findMany } = build([], 'none');
    await expect(
      service.getWorkspaceMonitoringSummary('stranger', 'ws-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(findMany).not.toHaveBeenCalled();
  });
});
