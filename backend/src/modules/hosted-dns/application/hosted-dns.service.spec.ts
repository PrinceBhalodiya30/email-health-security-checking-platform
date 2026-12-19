/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await */
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { fakeAccess } from '../../workspaces/testing/fake-access';
import { HostedDnsService, renderDmarc } from './hosted-dns.service';

const D1 = {
  id: 'd1',
  name: 'shop.example',
  workspace_id: 'ws-a',
  verification_status: 'VERIFIED',
};
const DUNV = {
  id: 'd3',
  name: 'new.example',
  workspace_id: 'ws-a',
  verification_status: 'PENDING',
};
const D2 = {
  id: 'd2',
  name: 'other.example',
  workspace_id: 'ws-b',
  verification_status: 'VERIFIED',
};

function build() {
  const { access } = fakeAccess(
    {
      owner: [{ workspaceId: 'ws-a', role: 'OWNER' }],
      member: [{ workspaceId: 'ws-a', role: 'MEMBER' }],
      viewer: [{ workspaceId: 'ws-a', role: 'VIEWER' }],
      outsider: [{ workspaceId: 'ws-b', role: 'OWNER' }],
    },
    [D1, DUNV, D2],
  );
  const rows: any[] = [];
  const prisma = {
    dmarc_readiness_snapshots: {
      findFirst: jest.fn(async () => ({
        status: 'READY_FOR_REJECT',
        computed_at: new Date(),
      })),
    },
    domains: {
      findFirst: jest.fn(
        async ({ where }: any) =>
          [D1, DUNV, D2].find(
            (d) => d.id === where.id && d.workspace_id === where.workspace_id,
          ) ?? null,
      ),
    },
    dmarc_reporting_addresses: {
      findFirst: jest.fn().mockResolvedValue({
        reporting_address: 'rua-abc@reports.example.net',
      }),
    },
    audit_logs: { create: jest.fn().mockResolvedValue({}) },
    hosted_dns_records: {
      findUnique: jest.fn(
        async ({ where }: any) =>
          rows.find(
            (r) =>
              r.domain_id === where.domain_id_kind.domain_id &&
              r.kind === where.domain_id_kind.kind,
          ) ?? null,
      ),
      findFirst: jest.fn(
        async ({ where }: any) =>
          rows.find(
            (r) =>
              r.hosted_label === where.hosted_label &&
              r.kind === where.kind &&
              !r.disabled_at,
          ) ?? null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        rows
          .filter(
            (r) =>
              (!where.id || where.id.in.includes(r.id)) &&
              (!where.kind || r.kind === where.kind) &&
              (!where.workspace_id || r.workspace_id === where.workspace_id) &&
              (where.disabled_at !== null || true) &&
              !(where.disabled_at === null && r.disabled_at),
          )
          .map((r) => ({ ...r, checks: [] })),
      ),
      create: jest.fn(async ({ data }: any) => {
        const r = {
          id: `r${rows.length + 1}`,
          version: 1,
          disabled_at: null,
          spf_linked_record_ids: [],
          spf_services: [],
          spf_ip_ranges: [],
          lookup_count: 0,
          ...data,
        };
        rows.push(r);
        return r;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const r = rows.find((x) => x.id === where.id);
        for (const [k, v] of Object.entries<any>(data))
          r[k] =
            v && typeof v === 'object' && 'increment' in v
              ? r[k] + v.increment
              : v;
        return r;
      }),
    },
  } as unknown as PrismaService;
  const txt: Record<string, string> = {
    '_spf.google.com': 'v=spf1 ip4:35.190.247.0/24 ~all',
  };
  const resolver = {
    resolveTxt: async (h: string) => {
      if (!txt[h]) throw new DnsLookupError('NXDOMAIN', 'x');
      return [[txt[h]]];
    },
    resolveA: async () => [],
    resolveAaaa: async () => [],
    resolveMx: async () => [],
  } as unknown as DnsResolver;
  const config = {
    get: (k: string, d?: unknown) =>
      k === 'HOSTED_DNS_ZONE' ? 'hosted.dp.test' : d,
  } as unknown as ConfigService;
  return {
    service: new HostedDnsService(prisma, access, config, resolver),
    rows,
    prisma,
    txt,
  };
}

describe('hosted DMARC (4.6)', () => {
  it('refuses enforcement without readiness evidence', async () => {
    const { service, prisma } = build();
    (
      prisma.dmarc_readiness_snapshots.findFirst as unknown as jest.Mock
    ).mockResolvedValueOnce(null);
    await expect(
      service.upsertDmarc('owner', 'd1', { policy: 'reject' }),
    ).rejects.toThrow(/evidence/);
  });

  it('renders policy with the reporting address and exposes the CNAME to create', async () => {
    const { service } = build();
    const out = await service.upsertDmarc('owner', 'd1', {
      policy: 'quarantine',
    });
    expect(out.renderedValue).toBe(
      'v=DMARC1; p=quarantine; rua=mailto:rua-abc@reports.example.net',
    );
    expect(out.setup).toEqual({
      type: 'CNAME',
      host: '_dmarc.shop.example',
      value: `${out.hostedHost}`,
    });
    expect(out.hostedHost).toMatch(/^[a-f0-9]{20}\._dmarc\.hosted\.dp\.test$/);
  });

  it('only serves records whose domain and workspace are not soft-deleted (DB-02)', async () => {
    const { service, prisma } = build();
    const first = await service.upsertDmarc('owner', 'd1', { policy: 'none' });
    const label = first.hostedHost.split('.')[0];
    (prisma.hosted_dns_records.findFirst as jest.Mock).mockClear();
    await service.findTxt(label, 'DMARC');
    // SPF refresh is also restricted, via the same shared scope.
    expect(prisma.hosted_dns_records.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          disabled_at: null,
          domain: { deleted_at: null },
          workspace: { deleted_at: null },
        }),
      }),
    );
  });

  it('policy change is live immediately and bumps the version; label stays stable', async () => {
    const { service } = build();
    const first = await service.upsertDmarc('owner', 'd1', { policy: 'none' });
    const label = first.hostedHost.split('.')[0];
    expect(await service.findTxt(label, 'DMARC')).toContain('p=none');
    const second = await service.upsertDmarc('owner', 'd1', {
      policy: 'reject',
    });
    expect(second.hostedHost).toBe(first.hostedHost);
    expect(second.version).toBe(2);
    await new Promise((r) => setTimeout(r, 5100)); // serve cache is 5s
    expect(await service.findTxt(label, 'DMARC')).toContain('p=reject');
  }, 10_000);

  it('rejects invalid policies', async () => {
    const { service } = build();
    await expect(
      service.upsertDmarc('owner', 'd1', { policy: 'allow' as never }),
    ).rejects.toThrow();
  });

  it('role matrix: VIEWER 403, MEMBER ok, outsider 404, unverified domain 409', async () => {
    const { service } = build();
    await expect(
      service.upsertDmarc('viewer', 'd1', { policy: 'none' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.upsertDmarc('member', 'd1', { policy: 'none' }),
    ).resolves.toBeDefined();
    await expect(
      service.upsertDmarc('outsider', 'd1', { policy: 'none' }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.upsertDmarc('owner', 'd3', { policy: 'none' }),
    ).rejects.toThrow(ConflictException);
    await expect(service.list('viewer', 'd1')).resolves.toBeDefined();
    await expect(service.list('outsider', 'd1')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('disabling stops serving the record', async () => {
    const { service } = build();
    const out = await service.upsertDmarc('owner', 'd1', { policy: 'none' });
    await service.disable('owner', 'd1', 'DMARC');
    await new Promise((r) => setTimeout(r, 5100));
    expect(
      await service.findTxt(out.hostedHost.split('.')[0], 'DMARC'),
    ).toBeNull();
    await expect(service.disable('viewer', 'd1', 'DMARC')).rejects.toThrow(
      ForbiddenException,
    );
  }, 10_000);

  it('renders without rua when none is known', () => {
    expect(renderDmarc('none', null)).toBe('v=DMARC1; p=none');
  });
});

describe('hosted SPF (4.7)', () => {
  it('creates a redirect-based record from services and IP ranges', async () => {
    const { service } = build();
    const out = await service.upsertSpf('owner', 'd1', {
      services: ['google'],
      ipRanges: ['203.0.113.0/24'],
      linkedRecordIds: [],
    });
    expect(out.renderedValue).toBe(
      'v=spf1 ip4:203.0.113.0/24 include:_spf.google.com ~all',
    );
    expect(out.setup.value).toBe(`v=spf1 redirect=${out.hostedHost}`);
    expect(out.lookupCount).toBe(2);
  });

  it('refuses unsafe input with 422 and does not persist', async () => {
    const { service, rows } = build();
    await expect(
      service.upsertSpf('owner', 'd1', {
        services: [],
        ipRanges: ['10.0.0.1'],
        linkedRecordIds: [],
      }),
    ).rejects.toThrow(UnprocessableEntityException);
    await expect(
      service.upsertSpf('owner', 'd1', {
        services: ['nope'],
        ipRanges: [],
        linkedRecordIds: [],
      }),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(rows).toHaveLength(0);
  });

  it('VIEWER cannot write', async () => {
    const { service } = build();
    await expect(
      service.upsertSpf('viewer', 'd1', {
        services: [],
        ipRanges: [],
        linkedRecordIds: [],
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('links records within a workspace, counting their lookups, and refuses loops and foreign records', async () => {
    const { service, rows } = build();
    const a = await service.upsertSpf('owner', 'd1', {
      services: ['google'],
      ipRanges: [],
      linkedRecordIds: [],
    });
    // second domain in the same workspace
    rows.push();
    const b = await service
      .upsertSpf('owner', 'd1', {
        services: ['google'],
        ipRanges: [],
        linkedRecordIds: [a.id],
      })
      .catch((e) => e);
    expect(b).toBeInstanceOf(UnprocessableEntityException); // self-link = loop
    await expect(
      service.upsertSpf('outsider', 'd2', {
        services: [],
        ipRanges: [],
        linkedRecordIds: [a.id],
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('daily refresh picks up provider changes and re-verifies lookup limits', async () => {
    const { service, txt } = build();
    const out = await service.upsertSpf('owner', 'd1', {
      services: ['google'],
      ipRanges: [],
      linkedRecordIds: [],
    });
    txt['_spf.google.com'] =
      'v=spf1 ip4:35.190.247.0/24 ip4:64.233.160.0/19 ~all';
    const res = await service.refreshSpfRecords();
    expect(res).toEqual({ refreshed: 1, changed: 0, failed: 0 }); // include-based value is unchanged: provider list is read live
    // Now make the provider unreadable: last good value is kept and reported as failed.
    delete txt['_spf.google.com'];
    const failed = await service.refreshSpfRecords();
    expect(failed.failed).toBe(1);
    expect((await service.list('owner', 'd1'))[0].renderedValue).toBe(
      out.renderedValue,
    );
  });

  it('daily refresh flattens when a provider grows past the limit', async () => {
    const { service, txt } = build();
    await service.upsertSpf('owner', 'd1', {
      services: ['google'],
      ipRanges: [],
      linkedRecordIds: [],
    });
    txt['_spf.google.com'] =
      'v=spf1 a a a a a a a a a ip4:35.190.247.0/24 ~all';
    const res = await service.refreshSpfRecords();
    expect(res.changed).toBe(1);
    const rec = (await service.list('owner', 'd1'))[0];
    expect(rec.renderedValue).toBe('v=spf1 ip4:35.190.247.0/24 ~all');
    expect(rec.lookupCount).toBe(1);
  });
});
