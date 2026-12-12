/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await */
import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { HostedDnsService } from '../../hosted-dns/application/hosted-dns.service';
import { fakeAccess } from '../../workspaces/testing/fake-access';
import { CloudflareApi } from '../infrastructure/cloudflare-api';
import { CloudflareService } from './cloudflare.service';
import {
  mergeSpfInclude,
  planDmarcHosted,
  planSpfInclude,
} from './cloudflare-fix.logic';

const KEY = randomBytes(32).toString('base64');
const TOKEN = 'cf_live_token_0123456789abcdef';
const D1 = {
  id: 'd1',
  name: 'shop.example',
  workspace_id: 'ws-a',
  verification_status: 'VERIFIED',
};
const DUNV = {
  id: 'd3',
  name: 'pending.example',
  workspace_id: 'ws-a',
  verification_status: 'PENDING',
};
const D2 = {
  id: 'd2',
  name: 'victim.example',
  workspace_id: 'ws-b',
  verification_status: 'VERIFIED',
};

function build(
  zoneRecords: Array<{
    id: string;
    type: string;
    name: string;
    content: string;
  }>,
  opts: { key?: string | null; zones?: string[] } = {},
) {
  const { access } = fakeAccess(
    {
      owner: [{ workspaceId: 'ws-a', role: 'OWNER' }],
      admin: [{ workspaceId: 'ws-a', role: 'ADMIN' }],
      member: [{ workspaceId: 'ws-a', role: 'MEMBER' }],
      viewer: [{ workspaceId: 'ws-a', role: 'VIEWER' }],
      outsider: [{ workspaceId: 'ws-b', role: 'OWNER' }],
    },
    [D1, DUNV, D2],
  );
  let conn: any = null;
  const audits: any[] = [];
  const hostedRows: any[] = [
    {
      domain_id: 'd1',
      kind: 'DMARC',
      hosted_label: 'a1b2c3d4e5f6a7b8c9d0',
      disabled_at: null,
    },
    {
      domain_id: 'd1',
      kind: 'SPF',
      hosted_label: '0f0e0d0c0b0a09080706',
      disabled_at: null,
    },
  ];
  const prisma = {
    domains: {
      findFirst: jest.fn(
        async ({ where }: any) =>
          [D1, DUNV, D2].find(
            (d) => d.id === where.id && d.workspace_id === where.workspace_id,
          ) ?? null,
      ),
    },
    cloudflare_connections: {
      findUnique: jest.fn(async () => conn),
      upsert: jest.fn(async ({ create }: any) => (conn = { ...create })),
      deleteMany: jest.fn(async () => {
        conn = null;
      }),
    },
    hosted_dns_records: {
      findUnique: jest.fn(
        async ({ where }: any) =>
          hostedRows.find(
            (r) =>
              r.domain_id === where.domain_id_kind.domain_id &&
              r.kind === where.domain_id_kind.kind,
          ) ?? null,
      ),
    },
    audit_logs: { create: jest.fn(async ({ data }: any) => audits.push(data)) },
  } as unknown as PrismaService;
  const config = {
    get: (k: string, d?: unknown) =>
      k === 'CLOUDFLARE_TOKEN_ENCRYPTION_KEY'
        ? opts.key === null
          ? ''
          : (opts.key ?? KEY)
        : k === 'HOSTED_DNS_ZONE'
          ? 'hosted.dp.test'
          : d,
  } as unknown as ConfigService;
  const resolver = {
    resolveTxt: async (h: string) => {
      if (h === '_spf.google.com') return [['v=spf1 ip4:35.190.247.0/24 ~all']];
      if (h === 'mailgun.org') return [['v=spf1 ip4:198.61.254.0/23 ~all']];
      throw new DnsLookupError('NXDOMAIN', 'x');
    },
  } as unknown as DnsResolver;
  const calls = {
    created: [] as any[],
    patched: [] as any[],
    listed: [] as any[],
    zonesQueried: [] as string[],
  };
  const api: CloudflareApi = {
    verifyToken: jest.fn(async (t) => t === TOKEN),
    findZones: jest.fn(async (_t, name) => {
      calls.zonesQueried.push(name);
      return (opts.zones ?? ['shop.example']).includes(name)
        ? [{ id: 'zone1', name }]
        : [];
    }),
    listRecords: jest.fn(async (_t, _z, type, name) => {
      calls.listed.push({ type, name });
      return zoneRecords.filter((r) => r.type === type && r.name === name);
    }),
    createRecord: jest.fn(async (_t, _z, rec) => {
      calls.created.push(rec);
    }),
    updateRecordContent: jest.fn(async (_t, _z, id, content) => {
      calls.patched.push({ id, content });
    }),
  };
  const hosted = new HostedDnsService(prisma, access, config, resolver);
  return {
    service: new CloudflareService(
      prisma,
      access,
      config,
      hosted,
      api,
      resolver,
    ),
    calls,
    audits,
    getConn: () => conn,
    api,
  };
}

const SPF = {
  id: 'rec-spf',
  type: 'TXT',
  name: 'shop.example',
  content: '"v=spf1 include:mailgun.org -all"',
};
const UNRELATED = [
  { id: 'rec-mx', type: 'MX', name: 'shop.example', content: 'mx.example' },
  {
    id: 'rec-verify',
    type: 'TXT',
    name: 'shop.example',
    content: 'google-site-verification=abc',
  },
  {
    id: 'rec-www',
    type: 'CNAME',
    name: 'www.shop.example',
    content: 'shop.example',
  },
];

describe('Cloudflare integration (4.12)', () => {
  describe('connection and token handling', () => {
    it('verifies, encrypts at rest, never returns or audits the token', async () => {
      const t = build([]);
      const status = await t.service.connect('owner', 'ws-a', TOKEN);
      expect(status).toMatchObject({
        connected: true,
        tokenLast4: TOKEN.slice(-4),
      });
      expect(JSON.stringify(status)).not.toContain(TOKEN);
      expect(JSON.stringify(t.getConn())).not.toContain(TOKEN);
      expect(t.getConn().token_ciphertext).toBeTruthy();
      expect(JSON.stringify(t.audits)).not.toContain(TOKEN);
    });
    it('rejects tokens Cloudflare says are invalid', async () => {
      await expect(
        build([]).service.connect('owner', 'ws-a', 'wrong_token_wrong_token_x'),
      ).rejects.toThrow(BadRequestException);
    });
    it('is unavailable (503) without an encryption key', async () => {
      await expect(
        build([], { key: null }).service.connect('owner', 'ws-a', TOKEN),
      ).rejects.toThrow(ServiceUnavailableException);
    });
    it('only OWNER/ADMIN may connect/disconnect; others and outsiders are refused', async () => {
      const t = build([]);
      await expect(t.service.connect('member', 'ws-a', TOKEN)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(t.service.connect('viewer', 'ws-a', TOKEN)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(
        t.service.connect('outsider', 'ws-a', TOKEN),
      ).rejects.toThrow(NotFoundException);
      await t.service.connect('admin', 'ws-a', TOKEN);
      await expect(t.service.disconnect('viewer', 'ws-a')).rejects.toThrow(
        ForbiddenException,
      );
      await t.service.disconnect('admin', 'ws-a');
      expect(t.getConn()).toBeNull();
    });
  });

  describe('ownership restriction', () => {
    it("refuses another workspace's domain, an unverified domain, and non-admin roles", async () => {
      const t = build([]);
      await t.service.connect('owner', 'ws-a', TOKEN);
      await expect(
        t.service.apply('owner', 'd2', {
          action: 'SPF_ADD_SERVICE',
          service: 'google',
        }),
      ).rejects.toThrow(NotFoundException);
      await expect(
        t.service.apply('outsider', 'd1', {
          action: 'SPF_ADD_SERVICE',
          service: 'google',
        }),
      ).rejects.toThrow(NotFoundException);
      await expect(
        t.service.apply('owner', 'd3', {
          action: 'SPF_ADD_SERVICE',
          service: 'google',
        }),
      ).rejects.toThrow(ConflictException);
      await expect(
        t.service.apply('viewer', 'd1', {
          action: 'SPF_ADD_SERVICE',
          service: 'google',
        }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        t.service.apply('member', 'd1', {
          action: 'SPF_ADD_SERVICE',
          service: 'google',
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(t.calls.created).toHaveLength(0);
      expect(t.calls.patched).toHaveLength(0);
    });
    it('requires a connected token and a zone matching the domain exactly', async () => {
      const noConn = build([]);
      await expect(
        noConn.service.plan('owner', 'd1', {
          action: 'SPF_ADD_SERVICE',
          service: 'google',
        }),
      ).rejects.toThrow(ConflictException);
      const noZone = build([], { zones: [] });
      await noZone.service.connect('owner', 'ws-a', TOKEN);
      await expect(
        noZone.service.plan('owner', 'd1', {
          action: 'SPF_ADD_SERVICE',
          service: 'google',
        }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('safe SPF update', () => {
    it('plan changes nothing; apply patches ONLY the SPF record, content only, inserting before -all', async () => {
      const t = build([SPF, ...UNRELATED]);
      await t.service.connect('owner', 'ws-a', TOKEN);
      const plan = await t.service.plan('owner', 'd1', {
        action: 'SPF_ADD_SERVICE',
        service: 'google',
      });
      expect(plan.changes[0]).toMatchObject({
        op: 'update',
        before: 'v=spf1 include:mailgun.org -all',
        after: 'v=spf1 include:mailgun.org include:_spf.google.com -all',
      });
      expect(t.calls.patched).toHaveLength(0);
      await t.service.apply('owner', 'd1', {
        action: 'SPF_ADD_SERVICE',
        service: 'google',
      });
      expect(t.calls.patched).toEqual([
        {
          id: 'rec-spf',
          content: 'v=spf1 include:mailgun.org include:_spf.google.com -all',
        },
      ]);
      expect(t.calls.created).toHaveLength(0);
      expect(t.audits.at(-1)).toMatchObject({
        action: 'cloudflare.dns_fix_applied',
        entity_id: 'd1',
      });
    });
    it('is a no-op when already included', async () => {
      const t = build([
        { ...SPF, content: 'v=spf1 include:_spf.google.com ~all' },
      ]);
      await t.service.connect('owner', 'ws-a', TOKEN);
      const r = await t.service.apply('owner', 'd1', {
        action: 'SPF_ADD_SERVICE',
        service: 'google',
      });
      expect(r.applied).toBe(0);
      expect(t.calls.patched).toHaveLength(0);
    });
    it('creates an SPF record only when none exists', async () => {
      const t = build(UNRELATED);
      await t.service.connect('owner', 'ws-a', TOKEN);
      await t.service.apply('owner', 'd1', {
        action: 'SPF_ADD_SERVICE',
        service: 'google',
      });
      expect(t.calls.created).toEqual([
        {
          type: 'TXT',
          name: 'shop.example',
          content: 'v=spf1 include:_spf.google.com ~all',
        },
      ]);
    });
    it('refuses duplicate SPF records and redirect= records rather than guessing', async () => {
      const dup = build([SPF, { ...SPF, id: 'rec-spf2' }]);
      await dup.service.connect('owner', 'ws-a', TOKEN);
      await expect(
        dup.service.apply('owner', 'd1', {
          action: 'SPF_ADD_SERVICE',
          service: 'google',
        }),
      ).rejects.toThrow(UnprocessableEntityException);
      const redir = build([
        { ...SPF, content: 'v=spf1 redirect=_spf.elsewhere.example' },
      ]);
      await redir.service.connect('owner', 'ws-a', TOKEN);
      await expect(
        redir.service.apply('owner', 'd1', {
          action: 'SPF_ADD_SERVICE',
          service: 'google',
        }),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(dup.calls.patched.length + redir.calls.patched.length).toBe(0);
    });
    it('refuses services that are not in the catalog (no arbitrary includes)', async () => {
      const t = build([SPF]);
      await t.service.connect('owner', 'ws-a', TOKEN);
      await expect(
        t.service.apply('owner', 'd1', {
          action: 'SPF_ADD_SERVICE',
          service: 'evil.example',
        }),
      ).rejects.toThrow(BadRequestException);
    });
    it('refuses a change that would exceed the 10 lookup limit', async () => {
      const heavy = {
        id: 'rec-spf',
        type: 'TXT',
        name: 'shop.example',
        content: `v=spf1 ${'a '.repeat(10)}~all`,
      };
      const t = build([heavy]);
      await t.service.connect('owner', 'ws-a', TOKEN);
      await expect(
        t.service.apply('owner', 'd1', {
          action: 'SPF_ADD_SERVICE',
          service: 'google',
        }),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(t.calls.patched).toHaveLength(0);
    });
  });

  describe('hosted record fixes', () => {
    it('SPF_USE_HOSTED replaces only the SPF record with a redirect to our host', async () => {
      const t = build([SPF, ...UNRELATED]);
      await t.service.connect('owner', 'ws-a', TOKEN);
      await t.service.apply('owner', 'd1', { action: 'SPF_USE_HOSTED' });
      expect(t.calls.patched).toEqual([
        {
          id: 'rec-spf',
          content: 'v=spf1 redirect=0f0e0d0c0b0a09080706._spf.hosted.dp.test',
        },
      ]);
    });
    it('DMARC_USE_HOSTED creates the _dmarc CNAME, and refuses to coexist with a TXT record', async () => {
      const t = build([]);
      await t.service.connect('owner', 'ws-a', TOKEN);
      await t.service.apply('owner', 'd1', { action: 'DMARC_USE_HOSTED' });
      expect(t.calls.created).toEqual([
        {
          type: 'CNAME',
          name: '_dmarc.shop.example',
          content: 'a1b2c3d4e5f6a7b8c9d0._dmarc.hosted.dp.test',
        },
      ]);
      const blocked = build([
        {
          id: 'r',
          type: 'TXT',
          name: '_dmarc.shop.example',
          content: 'v=DMARC1; p=none',
        },
      ]);
      await blocked.service.connect('owner', 'ws-a', TOKEN);
      await expect(
        blocked.service.apply('owner', 'd1', { action: 'DMARC_USE_HOSTED' }),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(blocked.calls.created).toHaveLength(0);
    });
    it('requires the hosted record to exist first', async () => {
      const t = build([]);
      await t.service.connect('owner', 'ws-a', TOKEN);
      (t.service as any).prisma.hosted_dns_records.findUnique = jest
        .fn()
        .mockResolvedValue(null);
      await expect(
        t.service.apply('owner', 'd1', { action: 'DMARC_USE_HOSTED' }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('plan logic (pure)', () => {
    it('merges includes ahead of the terminal all and preserves every other term', () => {
      expect(
        mergeSpfInclude(
          'v=spf1 ip4:1.2.3.4 a mx include:a.example ~all',
          'b.example',
        ),
      ).toBe(
        'v=spf1 ip4:1.2.3.4 a mx include:a.example include:b.example ~all',
      );
      expect(mergeSpfInclude('v=spf1 ip4:1.2.3.4', 'b.example')).toBe(
        'v=spf1 ip4:1.2.3.4 include:b.example ~all',
      );
      expect(
        mergeSpfInclude('v=spf1 include:b.example -all', 'B.example'),
      ).toBe('v=spf1 include:b.example -all');
    });
    it('never plans a delete', () => {
      const plans = [
        planSpfInclude('shop.example', [SPF, ...UNRELATED], 'x.example'),
        planDmarcHosted(
          'shop.example',
          [
            {
              id: 'c',
              type: 'CNAME',
              name: '_dmarc.shop.example',
              content: 'old.example.',
            },
          ],
          'new.example',
        ),
      ];
      for (const p of plans)
        for (const c of p.changes)
          expect(['create', 'update', 'noop']).toContain(c.op);
    });
    it('ignores records at other names even if returned by the API', () => {
      const p = planSpfInclude(
        'shop.example',
        [
          {
            id: 'x',
            type: 'TXT',
            name: 'mail.shop.example',
            content: 'v=spf1 -all',
          },
        ],
        'g.example',
      );
      expect(p.changes[0].op).toBe('create');
    });
  });
});
