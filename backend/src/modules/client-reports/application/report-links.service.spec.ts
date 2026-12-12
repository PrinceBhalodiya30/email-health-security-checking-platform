/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await, @typescript-eslint/unbound-method */
import {
  ForbiddenException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { fakeAccess } from '../../workspaces/testing/fake-access';
import { WorkspaceBrandingService } from '../../workspaces/application/workspace-branding.service';
import { ReportLinksService, hashReportToken } from './report-links.service';

const DOMAIN = { id: 'd1', name: 'shop.example', workspace_id: 'ws-a' };
const OTHER = { id: 'd2', name: 'other.example', workspace_id: 'ws-b' };

function build() {
  const { access } = fakeAccess(
    {
      owner: [{ workspaceId: 'ws-a', role: 'OWNER' }],
      member: [{ workspaceId: 'ws-a', role: 'MEMBER' }],
      viewer: [{ workspaceId: 'ws-a', role: 'VIEWER' }],
      outsider: [{ workspaceId: 'ws-b', role: 'OWNER' }],
    },
    [DOMAIN, OTHER],
  );
  const links: Record<string, any> = {};
  const prisma = {
    domains: {
      findFirst: jest.fn(
        async ({ where }: any) =>
          [DOMAIN, OTHER].find(
            (d) => d.id === where.id && d.workspace_id === where.workspace_id,
          ) ?? null,
      ),
    },
    report_share_links: {
      create: jest.fn(
        async ({ data }: any) =>
          (links[data.token_hash] = {
            id: `l-${Object.keys(links).length}`,
            created_at: new Date(),
            revoked_at: null,
            last_viewed_at: null,
            ...data,
          }),
      ),
      findUnique: jest.fn(async ({ where }: any) => {
        const l = links[where.token_hash];
        return l
          ? {
              ...l,
              domain: {
                id: l.domain_id,
                name: 'shop.example',
                deleted_at: null,
                last_scan_id: 's1',
              },
              workspace: { deleted_at: null },
            }
          : null;
      }),
      findFirst: jest.fn(
        async ({ where }: any) =>
          Object.values(links).find(
            (l: any) =>
              l.id === where.id &&
              l.domain_id === where.domain_id &&
              l.workspace_id === where.workspace_id,
          ) ?? null,
      ),
      findMany: jest.fn(async () => Object.values(links)),
      update: jest.fn(async ({ where, data }: any) => {
        const l: any = Object.values(links).find((x: any) => x.id === where.id);
        Object.assign(l, data);
        return l;
      }),
    },
    scans: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 's2',
          score_total: 90,
          grade: 'A',
          completed_at: new Date('2026-12-10'),
        },
        {
          id: 's1',
          score_total: 70,
          grade: 'C',
          completed_at: new Date('2026-11-10'),
        },
      ]),
    },
    scan_checks: {
      findMany: jest.fn().mockResolvedValue([
        { check_type: 'SPF', status: 'PASS', summary: 'ok' },
        { check_type: 'DKIM', status: 'SKIPPED', summary: 'no selector' },
        { check_type: 'DMARC', status: 'ERROR', summary: null },
      ]),
    },
    audit_logs: { create: jest.fn().mockResolvedValue({}) },
    workspaces: {
      findFirst: jest.fn().mockResolvedValue({
        brand_company_name: 'Acme',
        brand_logo_url: 'https://cdn.acme.com/l.png',
        brand_color: '#112233',
        brand_report_footer: 'Acme Ltd',
      }),
    },
  } as unknown as PrismaService;
  const branding = new WorkspaceBrandingService(prisma, access);
  return {
    service: new ReportLinksService(prisma, access, branding),
    links,
    prisma,
  };
}

describe('white-label report links (4.5)', () => {
  it('creates a link, stores only the token hash and audits', async () => {
    const { service, links, prisma } = build();
    const out = await service.create('owner', 'd1', 30);
    expect(out.token.length).toBeGreaterThanOrEqual(43);
    expect(Object.keys(links)).toEqual([hashReportToken(out.token)]);
    expect(JSON.stringify(links)).not.toContain(out.token);
    expect(prisma.audit_logs.create).toHaveBeenCalled();
    expect(
      JSON.stringify((prisma.audit_logs.create as jest.Mock).mock.calls),
    ).not.toContain(out.token);
  });

  it('VIEWER cannot create or revoke; MEMBER can', async () => {
    const { service } = build();
    await expect(service.create('viewer', 'd1')).rejects.toThrow(
      ForbiddenException,
    );
    const created = await service.create('member', 'd1');
    await expect(service.revoke('viewer', 'd1', created.id)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.list('viewer', 'd1')).resolves.toHaveLength(1); // read-only allowed
  });

  it('isolates workspaces: an outsider cannot create, list or revoke links for another workspace domain', async () => {
    const { service } = build();
    const created = await service.create('owner', 'd1');
    await expect(service.create('outsider', 'd1')).rejects.toThrow();
    await expect(service.list('outsider', 'd1')).rejects.toThrow();
    await expect(
      service.revoke('outsider', 'd1', created.id),
    ).rejects.toThrow();
  });

  it('serves the public branded view: latest scan, history, branding, and NOT_ASSESSED for unperformed checks', async () => {
    const { service } = build();
    const { token } = await service.create('owner', 'd1');
    const view = await service.getPublic(token);
    expect(view.branding.companyName).toBe('Acme');
    expect(view.domain).toBe('shop.example');
    expect(view.latest?.score).toBe(90);
    expect(view.history.map((h) => h.score)).toEqual([70, 90]); // oldest first
    expect(view.latest?.checks.map((c) => c.status)).toEqual([
      'PASS',
      'NOT_ASSESSED',
      'NOT_ASSESSED',
    ]);
    expect(JSON.stringify(view)).not.toMatch(/user_id|workspace_id|token_hash/);
  });

  it('unknown or malformed tokens are 404; revoked and expired are 410', async () => {
    const { service } = build();
    await expect(service.getPublic('x')).rejects.toThrow(NotFoundException);
    await expect(service.getPublic('A'.repeat(43))).rejects.toThrow(
      NotFoundException,
    );
    const { token, id } = await service.create('owner', 'd1', 1);
    await service.revoke('owner', 'd1', id);
    await expect(service.getPublic(token)).rejects.toThrow(GoneException);
    const second = await service.create('owner', 'd1', 1);
    await expect(
      service.getPublic(second.token, new Date(Date.now() + 2 * 86_400_000)),
    ).rejects.toThrow(GoneException);
  });

  it('revoke is idempotent', async () => {
    const { service, prisma } = build();
    const { id } = await service.create('owner', 'd1');
    await service.revoke('owner', 'd1', id);
    await service.revoke('owner', 'd1', id);
    expect(
      (prisma.report_share_links.update as jest.Mock).mock.calls.filter(
        (c) => c[0].data.revoked_at,
      ),
    ).toHaveLength(1);
  });
});
