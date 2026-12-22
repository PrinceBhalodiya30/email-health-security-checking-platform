/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/unbound-method, @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await */
import { randomBytes } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { openSecret } from '../../../common/crypto/secret-box';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { HostedDnsService } from '../../hosted-dns/application/hosted-dns.service';
import { fakeAccess } from '../../workspaces/testing/fake-access';
import {
  CloudflareApi,
  CloudflareApiError,
} from '../infrastructure/cloudflare-api';
import { CloudflareOAuthError } from '../infrastructure/cloudflare-oauth';
import { CloudflareService, zoneCoversDomain } from './cloudflare.service';
import {
  comparePublicDns,
  mergeSpfInclude,
  planDmarcHosted,
  planSpfInclude,
  verifyApplied,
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

interface CfRec {
  id: string;
  type: string;
  name: string;
  content: string;
}

interface BuildOpts {
  key?: string | null;
  zones?: Array<{
    id: string;
    name: string;
    status?: string;
  }>;
  /** what Cloudflare answers to the edit-permission probe */
  editProbe?: boolean | null;
  /** listZones fails with this HTTP status */
  listZonesStatus?: number;
  /** a write fails like this instead of applying */
  writeFail?: { status: number; kind?: 'HTTP' | 'TIMEOUT' | 'NETWORK' };
  /** the write is accepted but the response is lost (timeout) */
  writeAppliedButLost?: boolean;
  /** the write "succeeds" but Cloudflare never stores it */
  dropWrites?: boolean;
  /** after any write, an unrelated record is altered behind our back */
  tamperUnrelated?: boolean;
  /** reads of records fail like this */
  readFail?: { status: number; kind?: 'HTTP' | 'TIMEOUT' | 'NETWORK' };
  rateLimitDenies?: boolean;
  /** what public DNS serves for TXT lookups (host -> values); `error` makes lookups fail */
  publicTxt?: Record<string, string[]> | 'error';
  /** pre-existing history rows */
  changes?: any[];
  queue?: any;
  oauth?: any;
  redis?: any;
  alerts?: any;
  cfg?: Record<string, unknown>;
}

function build(zoneRecords: CfRec[], opts: BuildOpts = {}) {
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
  let zoneBinding: any = null;
  const changes: any[] = [...(opts.changes ?? [])];
  const audits: any[] = [];
  const records: CfRec[] = zoneRecords.map((r) => ({ ...r }));
  let seq = 0;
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
  const p2002 = () =>
    new Prisma.PrismaClientKnownRequestError('unique', {
      code: 'P2002',
      clientVersion: 'test',
    });
  const readinessRow: { v: any } = {
    v: { status: 'READY_FOR_REJECT', computed_at: new Date() },
  };
  const prisma: any = {
    dmarc_readiness_snapshots: {
      findFirst: jest.fn(async () => readinessRow.v),
    },
    dmarc_reporting_addresses: { findFirst: jest.fn(async () => null) },
    domains: {
      findFirst: jest.fn(
        async ({ where }: any) =>
          [D1, DUNV, D2].find(
            (d) => d.id === where.id && d.workspace_id === where.workspace_id,
          ) ?? null,
      ),
      findUnique: jest.fn(
        async ({ where }: any) =>
          [D1, DUNV, D2].find((d) => d.id === where.id) ?? null,
      ),
    },
    cloudflare_connections: {
      findUnique: jest.fn(async () => conn),
      findMany: jest.fn(async () =>
        conn && conn.status === 'ACTIVE' && !conn.revoked_at
          ? [{ ...conn, _count: { zones: zoneBinding ? 1 : 0 } }]
          : [],
      ),
      findFirst: jest.fn(async ({ where }: any) =>
        conn &&
        conn.status === 'ACTIVE' &&
        !conn.revoked_at &&
        String(conn.label).toLowerCase() ===
          String(where.label.equals).toLowerCase()
          ? conn
          : null,
      ),
      create: jest.fn(async ({ data }: any) => {
        conn = {
          id: 'conn-1',
          label: 'Cloudflare',
          auth_type: 'API_TOKEN',
          ...data,
        };
        return conn;
      }),
      update: jest.fn(async ({ data }: any) => {
        conn = { ...conn, ...data };
        return conn;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (
          conn &&
          conn.id === where.id &&
          conn.refresh_ciphertext === where.refresh_ciphertext
        ) {
          conn = { ...conn, ...data };
          return { count: 1 };
        }
        return { count: 0 };
      }),
    },
    cloudflare_domain_zones: {
      findUnique: jest.fn(async () => zoneBinding),
      upsert: jest.fn(async ({ create, update }: any) => {
        zoneBinding = zoneBinding
          ? { ...zoneBinding, ...update }
          : { ...create };
        return zoneBinding;
      }),
      deleteMany: jest.fn(async () => {
        zoneBinding = null;
      }),
    },
    cloudflare_dns_changes: {
      create: jest.fn(async ({ data }: any) => {
        if (
          changes.some(
            (c) => c.domain_id === data.domain_id && c.status === 'PENDING',
          )
        ) {
          throw p2002();
        }
        const row = {
          id: `chg-${changes.length + 1}`,
          created_at: new Date(),
          ...data,
        };
        changes.push(row);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        for (const c of changes) {
          if (where.id?.in?.includes(c.id) && c.status === where.status) {
            Object.assign(c, data);
          }
        }
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = changes.find((c) => c.id === where.id);
        Object.assign(row, data);
        return row;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        where?.status === 'PENDING'
          ? changes
              .filter(
                (c) =>
                  c.domain_id === where.domain_id &&
                  c.status === 'PENDING' &&
                  c.created_at < where.created_at.lt,
              )
              .map((c) => ({ id: c.id }))
          : changes.map((c) => ({ ...c, applied_by: { email: 'o@x.test' } })),
      ),
      findFirst: jest.fn(
        async ({ where }: any) =>
          changes.find(
            (c) => c.id === where.id && c.domain_id === where.domain_id,
          ) ?? null,
      ),
      findUnique: jest.fn(
        async ({ where }: any) =>
          changes.find((c) => c.id === where.id) ?? null,
      ),
    },
    scan_checks: { findMany: jest.fn(async () => []) },
    hosted_dns_records: {
      findUnique: jest.fn(
        async ({ where }: any) =>
          hostedRows.find(
            (r) =>
              r.domain_id === where.domain_id_kind.domain_id &&
              r.kind === where.domain_id_kind.kind,
          ) ?? null,
      ),
      findMany: jest.fn(async () => hostedRows),
    },
    audit_logs: { create: jest.fn(async ({ data }: any) => audits.push(data)) },
    $transaction: jest.fn(async (ops: Array<Promise<unknown>>) =>
      Promise.all(ops),
    ),
  };
  const config = {
    get: (k: string, d?: unknown) =>
      opts.cfg && k in opts.cfg
        ? opts.cfg[k]
        : k === 'CLOUDFLARE_TOKEN_ENCRYPTION_KEY'
          ? opts.key === null
            ? ''
            : (opts.key ?? KEY)
          : k === 'HOSTED_DNS_ZONE'
            ? 'hosted.dp.test'
            : d,
  } as unknown as ConfigService;
  const resolver = {
    resolveCname: async () => {
      throw new DnsLookupError('NXDOMAIN', 'x');
    },
    resolveTxt: async (h: string) => {
      if (opts.publicTxt === 'error' && h === 'shop.example')
        throw new Error('resolver down');
      const served =
        typeof opts.publicTxt === 'object' ? opts.publicTxt[h] : undefined;
      if (served) return served.map((v) => [v]);
      if (h === '_spf.google.com') return [['v=spf1 ip4:35.190.247.0/24 ~all']];
      if (h === 'mailgun.org') return [['v=spf1 ip4:198.61.254.0/23 ~all']];
      throw new DnsLookupError('NXDOMAIN', 'x');
    },
  } as unknown as DnsResolver;
  const calls = {
    created: [] as any[],
    patched: [] as any[],
    deleted: [] as string[],
    zonesQueried: [] as string[],
  };
  const zones = opts.zones ?? [{ id: 'zone1', name: 'shop.example' }];
  const writeGuard = () => {
    if (opts.writeFail) {
      throw new CloudflareApiError(
        opts.writeFail.status,
        'upstream detail that must never reach the customer',
        opts.writeFail.kind ?? 'HTTP',
      );
    }
  };
  const afterWrite = () => {
    if (opts.tamperUnrelated) {
      const other = records.find((r) => r.id === 'rec-verify');
      if (other) other.content = 'google-site-verification=evil';
    }
    if (opts.writeAppliedButLost) {
      throw new CloudflareApiError(0, 'lost', 'TIMEOUT');
    }
  };
  const api: CloudflareApi = {
    verifyToken: jest.fn(async (t) => t === TOKEN),
    listZones: jest.fn(async () => {
      if (opts.listZonesStatus) {
        throw new CloudflareApiError(opts.listZonesStatus, 'nope');
      }
      return zones.map((z) => ({ ...z }));
    }),
    probeDnsEdit: jest.fn(async () =>
      opts.editProbe === undefined ? true : opts.editProbe,
    ),
    getZone: jest.fn(async (_t, id) => {
      calls.zonesQueried.push(id);
      const z = zones.find((x) => x.id === id);
      return z ? { ...z } : null;
    }),
    listRecords: jest.fn(async (_t, _z, type, name) => {
      if (opts.readFail) {
        throw new CloudflareApiError(
          opts.readFail.status,
          'x',
          opts.readFail.kind ?? 'HTTP',
        );
      }
      return records
        .filter((r) => r.type === type && r.name === name)
        .map((r) => ({ ...r }));
    }),
    createRecord: jest.fn(async (_t, _z, rec) => {
      writeGuard();
      calls.created.push(rec);
      const id = `new-${++seq}`;
      if (!opts.dropWrites) records.push({ id, ...rec });
      afterWrite();
      return { id };
    }),
    updateRecordContent: jest.fn(async (_t, _z, id, content) => {
      writeGuard();
      calls.patched.push({ id, content });
      const r = records.find((x) => x.id === id);
      if (r && !opts.dropWrites) r.content = content;
      afterWrite();
    }),
    deleteRecord: jest.fn(async (_t, _z, id) => {
      writeGuard();
      calls.deleted.push(id);
      const i = records.findIndex((x) => x.id === id);
      if (i >= 0 && !opts.dropWrites) records.splice(i, 1);
      afterWrite();
    }),
  };
  const rateLimit = opts.rateLimitDenies
    ? ({
        consume: jest.fn(async () => ({
          allowed: false,
          retryAfterSeconds: 30,
        })),
      } as any)
    : undefined;
  const hosted = new HostedDnsService(prisma, access, config, resolver);
  return {
    readinessRow,
    service: new CloudflareService(
      prisma,
      access,
      config,
      hosted,
      api,
      resolver,
      rateLimit,
      opts.oauth,
      opts.redis,
      opts.alerts,
      opts.queue,
    ),
    calls,
    audits,
    records,
    changes,
    getConn: () => conn,
    getBinding: () => zoneBinding,
    api,
    prisma,
  };
}

type Built = ReturnType<typeof build>;

/** Connects a token and binds zone1 to d1, as a customer would in the UI. */
async function bound(t: Built) {
  await t.service.connect('owner', 'ws-a', TOKEN);
  await t.service.selectZone('owner', 'd1', 'zone1');
  return t;
}

const GOOGLE = { action: 'SPF_ADD_SERVICE', service: 'google' } as const;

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
        accessibleZones: 1,
      });
      expect(JSON.stringify(status)).not.toContain(TOKEN);
      expect(JSON.stringify(t.getConn())).not.toContain(TOKEN);
      expect(t.getConn().token_ciphertext).toBeTruthy();
      expect(JSON.stringify(t.audits)).not.toContain(TOKEN);
    });
    it('stores a ciphertext that only the configured key can open', async () => {
      const t = build([]);
      await t.service.connect('owner', 'ws-a', TOKEN);
      const c = t.getConn();
      expect(
        openSecret(
          { ciphertext: c.token_ciphertext, iv: c.token_iv, tag: c.token_tag },
          Buffer.from(KEY, 'base64'),
        ),
      ).toBe(TOKEN);
      // wrong server key: the stored token is unusable, and the error is generic
      const other = randomBytes(32).toString('base64');
      (t.service as any).config = {
        get: (k: string) =>
          k === 'CLOUDFLARE_TOKEN_ENCRYPTION_KEY' ? other : undefined,
      };
      await expect(
        t.service.selectZone('owner', 'd1', 'zone1'),
      ).rejects.toThrow(/could not be decrypted/);
    });
    it('rejects tokens Cloudflare says are invalid', async () => {
      const t = build([], { listZonesStatus: 401 });
      await expect(
        t.service.connect('owner', 'ws-a', 'wrong_token_wrong_token_x'),
      ).rejects.toThrow(BadRequestException);
      expect(t.getConn()).toBeNull();
    });
    it('rejects a valid token that cannot list zones (missing Zone Read)', async () => {
      const t = build([], { listZonesStatus: 403 });
      await expect(t.service.connect('owner', 'ws-a', TOKEN)).rejects.toThrow(
        /Zone → Zone → Read/,
      );
      expect(t.getConn()).toBeNull();
    });
    it('rejects a valid token with no accessible zones', async () => {
      const t = build([], { zones: [] });
      await expect(t.service.connect('owner', 'ws-a', TOKEN)).rejects.toThrow(
        UnprocessableEntityException,
      );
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
    });
    it('disconnect wipes the secret and zone binding but keeps the row and history', async () => {
      const t = await bound(build([SPF]));
      await t.service.apply('owner', 'd1', GOOGLE);
      expect(t.changes).toHaveLength(1);
      await t.service.disconnect('admin', 'ws-a');
      const c = t.getConn();
      expect(c).toMatchObject({
        status: 'REVOKED',
        token_ciphertext: null,
        token_iv: null,
        token_tag: null,
        token_last4: null,
      });
      expect(c.revoked_at).toBeInstanceOf(Date);
      expect(t.getBinding()).toBeNull();
      expect(t.changes).toHaveLength(1);
      expect(t.audits.at(-1)).toMatchObject({
        action: 'cloudflare.disconnected',
      });
      expect((await t.service.status('owner', 'ws-a')).connected).toBe(false);
      await expect(t.service.apply('owner', 'd1', GOOGLE)).rejects.toThrow(
        ConflictException,
      );
    });
    it('can reconnect after a disconnect', async () => {
      const t = build([]);
      await t.service.connect('owner', 'ws-a', TOKEN);
      await t.service.disconnect('owner', 'ws-a');
      const again = await t.service.connect('owner', 'ws-a', TOKEN);
      expect(again.connected).toBe(true);
      expect(t.getConn()).toMatchObject({ status: 'ACTIVE', revoked_at: null });
    });
    it('throttles connection attempts before calling Cloudflare', async () => {
      const t = build([], { rateLimitDenies: true });
      await expect(t.service.connect('owner', 'ws-a', TOKEN)).rejects.toThrow(
        HttpException,
      );
      expect(t.api.verifyToken).not.toHaveBeenCalled();
    });
    it('accepts an account-scoped API token when /user/tokens/verify returns false but listZones succeeds', async () => {
      const t = build([]);
      (t.api.verifyToken as jest.Mock).mockResolvedValueOnce(false);
      const res = await t.service.connect(
        'owner',
        'ws-a',
        'acct-token-1234567890',
      );
      expect(res.connected).toBe(true);
      expect(res.accessibleZones).toBe(1);
    });
  });

  describe('zone selection and ownership', () => {
    it('lists only zones that could hold the domain', async () => {
      const t = build([], {
        zones: [
          { id: 'zone1', name: 'shop.example' },
          { id: 'zone9', name: 'other.example' },
          { id: 'zone8', name: 'example' },
        ],
      });
      await t.service.connect('owner', 'ws-a', TOKEN);
      const r = await t.service.zonesFor('owner', 'd1');
      expect(r.accessibleZones).toBe(3);
      expect(r.zones.map((z) => z.name).sort()).toEqual([
        'example',
        'shop.example',
      ]);
    });
    it('binds a zone that contains the domain and records who chose it', async () => {
      const t = build([]);
      await t.service.connect('owner', 'ws-a', TOKEN);
      const r = await t.service.selectZone('owner', 'd1', 'zone1');
      expect(r.permissions).toEqual({ dnsRead: true, dnsEdit: true });
      expect(t.getBinding()).toMatchObject({
        domain_id: 'd1',
        zone_id: 'zone1',
        zone_name: 'shop.example',
        selected_by_user_id: 'owner',
        workspace_id: 'ws-a',
      });
    });
    it('refuses a zone that does not contain the domain', async () => {
      const t = build([], {
        zones: [{ id: 'zone9', name: 'other.example' }],
      });
      await t.service.connect('owner', 'ws-a', TOKEN);
      await expect(
        t.service.selectZone('owner', 'd1', 'zone9'),
      ).rejects.toThrow(/does not contain/);
      expect(t.getBinding()).toBeNull();
    });
    it('refuses a zone id the token cannot access', async () => {
      const t = build([]);
      await t.service.connect('owner', 'ws-a', TOKEN);
      await expect(
        t.service.selectZone('owner', 'd1', 'zoneZZZZZZZZZZZZZZZZ'),
      ).rejects.toThrow(NotFoundException);
    });
    it('refuses a token Cloudflare denies DNS edit on', async () => {
      const t = build([], { editProbe: false });
      await t.service.connect('owner', 'ws-a', TOKEN);
      await expect(
        t.service.selectZone('owner', 'd1', 'zone1'),
      ).rejects.toThrow(/only read DNS/);
      expect(t.getBinding()).toBeNull();
    });
    it('refuses a token that cannot read the zone DNS (and never probes edit)', async () => {
      const t = build([], { readFail: { status: 403 } });
      await t.service.connect('owner', 'ws-a', TOKEN);
      await expect(
        t.service.selectZone('owner', 'd1', 'zone1'),
      ).rejects.toThrow(/cannot read DNS/);
      expect(t.api.probeDnsEdit).not.toHaveBeenCalled();
    });
    it('keeps edit access unknown when Cloudflare cannot tell, and says so', async () => {
      const t = build([], { editProbe: null });
      await t.service.connect('owner', 'ws-a', TOKEN);
      const r = await t.service.selectZone('owner', 'd1', 'zone1');
      expect(r.permissions).toEqual({ dnsRead: true, dnsEdit: null });
      expect(t.getBinding()).toBeTruthy();
    });
    it('refuses a zone that is not active yet', async () => {
      const t = build([], {
        zones: [
          {
            id: 'zone1',
            name: 'shop.example',
            status: 'pending',
          },
        ],
      });
      await t.service.connect('owner', 'ws-a', TOKEN);
      await expect(
        t.service.selectZone('owner', 'd1', 'zone1'),
      ).rejects.toThrow(/not active/);
    });
    it("refuses another workspace's domain and non-admin roles", async () => {
      const t = build([]);
      await t.service.connect('owner', 'ws-a', TOKEN);
      await expect(
        t.service.selectZone('owner', 'd2', 'zone1'),
      ).rejects.toThrow(NotFoundException);
      await expect(
        t.service.selectZone('outsider', 'd1', 'zone1'),
      ).rejects.toThrow(NotFoundException);
      await expect(
        t.service.selectZone('viewer', 'd1', 'zone1'),
      ).rejects.toThrow(ForbiddenException);
      await expect(t.service.zonesFor('member', 'd1')).rejects.toThrow(
        ForbiddenException,
      );
    });
    it('covers apex and subdomain relationships only', () => {
      expect(zoneCoversDomain('shop.example', 'shop.example')).toBe(true);
      expect(zoneCoversDomain('example', 'shop.example')).toBe(true);
      expect(zoneCoversDomain('shop.example', 'example')).toBe(false);
      expect(zoneCoversDomain('op.example', 'shop.example')).toBe(false);
    });
    it('domainState exposes connection and zone, never the token', async () => {
      const t = await bound(build([]));
      const st = await t.service.domainState('viewer', 'd1');
      expect(st).toMatchObject({
        connected: true,
        zone: { zoneId: 'zone1', zoneName: 'shop.example' },
      });
      expect(JSON.stringify(st)).not.toContain(TOKEN);
      await expect(t.service.domainState('outsider', 'd1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('ownership restriction', () => {
    it("refuses another workspace's domain, an unverified domain, and non-admin roles", async () => {
      const t = await bound(build([]));
      await expect(t.service.apply('owner', 'd2', GOOGLE)).rejects.toThrow(
        NotFoundException,
      );
      await expect(t.service.apply('outsider', 'd1', GOOGLE)).rejects.toThrow(
        NotFoundException,
      );
      await expect(t.service.apply('owner', 'd3', GOOGLE)).rejects.toThrow(
        ConflictException,
      );
      await expect(t.service.apply('viewer', 'd1', GOOGLE)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(t.service.apply('member', 'd1', GOOGLE)).rejects.toThrow(
        ForbiddenException,
      );
      expect(t.calls.created).toHaveLength(0);
      expect(t.calls.patched).toHaveLength(0);
    });
    it('requires a connected token and an explicitly selected zone', async () => {
      const noConn = build([]);
      await expect(noConn.service.plan('owner', 'd1', GOOGLE)).rejects.toThrow(
        ConflictException,
      );
      const noZone = build([]);
      await noZone.service.connect('owner', 'ws-a', TOKEN);
      await expect(noZone.service.plan('owner', 'd1', GOOGLE)).rejects.toThrow(
        /Select the Cloudflare zone/,
      );
      await expect(noZone.service.apply('owner', 'd1', GOOGLE)).rejects.toThrow(
        /Select the Cloudflare zone/,
      );
    });
    it('stops if the bound zone was renamed or lost behind our back', async () => {
      const t = await bound(build([SPF]));
      (t.api.getZone as jest.Mock).mockResolvedValueOnce({
        id: 'zone1',
        name: 'attacker.example',
      });
      await expect(t.service.apply('owner', 'd1', GOOGLE)).rejects.toThrow(
        /Select the zone again/,
      );
      (t.api.getZone as jest.Mock).mockResolvedValueOnce(null);
      await expect(t.service.apply('owner', 'd1', GOOGLE)).rejects.toThrow(
        ConflictException,
      );
      expect(t.calls.patched).toHaveLength(0);
    });
  });

  describe('safe SPF update', () => {
    it('plan changes nothing; apply patches ONLY the SPF record in place and keeps its id', async () => {
      const t = await bound(build([SPF, ...UNRELATED]));
      const plan = await t.service.plan('owner', 'd1', GOOGLE);
      expect(plan.changes[0]).toMatchObject({
        op: 'update',
        before: 'v=spf1 include:mailgun.org -all',
        after: 'v=spf1 include:mailgun.org include:_spf.google.com -all',
      });
      expect(t.calls.patched).toHaveLength(0);
      const r = await t.service.apply('owner', 'd1', GOOGLE);
      expect(r.status).toBe('VERIFIED');
      expect(t.calls.patched).toEqual([
        {
          id: 'rec-spf',
          content: 'v=spf1 include:mailgun.org include:_spf.google.com -all',
        },
      ]);
      expect(t.calls.created).toHaveLength(0);
      // exactly one SPF record, same id; every other record byte-for-byte unchanged
      const spf = t.records.filter((x) => x.content.includes('v=spf1'));
      expect(spf).toHaveLength(1);
      expect(spf[0].id).toBe('rec-spf');
      for (const u of UNRELATED) {
        expect(t.records.find((x) => x.id === u.id)).toEqual(u);
      }
      expect(t.audits.at(-1)).toMatchObject({
        action: 'cloudflare.dns_fix_applied',
        entity_id: 'd1',
      });
    });
    it('records previous and new values, actor and outcome in history', async () => {
      const t = await bound(build([SPF]));
      await t.service.apply('owner', 'd1', GOOGLE);
      expect(t.changes).toHaveLength(1);
      expect(t.changes[0]).toMatchObject({
        applied_by_user_id: 'owner',
        domain_id: 'd1',
        zone_id: 'zone1',
        action: 'SPF_ADD_SERVICE',
        service: 'google',
        status: 'VERIFIED',
      });
      expect(t.changes[0].changes[0]).toMatchObject({
        op: 'update',
        recordId: 'rec-spf',
        before: 'v=spf1 include:mailgun.org -all',
        after: 'v=spf1 include:mailgun.org include:_spf.google.com -all',
      });
      expect(t.changes[0].verified_at).toBeInstanceOf(Date);
      const h = await t.service.history('viewer', 'd1');
      expect(h[0]).toMatchObject({ status: 'VERIFIED', appliedBy: 'o@x.test' });
      await expect(t.service.history('outsider', 'd1')).rejects.toThrow(
        NotFoundException,
      );
    });
    it('is a no-op (and writes no history) when already included; repeat applies are safe', async () => {
      const t = await bound(build([SPF]));
      await t.service.apply('owner', 'd1', GOOGLE);
      const again = await t.service.apply('owner', 'd1', GOOGLE);
      expect(again).toMatchObject({ status: 'UNCHANGED', applied: 0 });
      expect(t.calls.patched).toHaveLength(1);
      expect(t.changes).toHaveLength(1);
    });
    it('creates an SPF record only when none exists, and records the new id', async () => {
      const t = await bound(build(UNRELATED));
      const r = await t.service.apply('owner', 'd1', GOOGLE);
      expect(r.status).toBe('VERIFIED');
      expect(t.calls.created).toEqual([
        {
          type: 'TXT',
          name: 'shop.example',
          content: 'v=spf1 include:_spf.google.com ~all',
        },
      ]);
      expect(t.changes[0].changes[0].recordId).toMatch(/^new-/);
      for (const u of UNRELATED) {
        expect(t.records.find((x) => x.id === u.id)).toEqual(u);
      }
    });
    it('refuses duplicate SPF records and redirect= records rather than guessing', async () => {
      const dup = await bound(build([SPF, { ...SPF, id: 'rec-spf2' }]));
      await expect(dup.service.apply('owner', 'd1', GOOGLE)).rejects.toThrow(
        UnprocessableEntityException,
      );
      const redir = await bound(
        build([{ ...SPF, content: 'v=spf1 redirect=_spf.elsewhere.example' }]),
      );
      await expect(redir.service.apply('owner', 'd1', GOOGLE)).rejects.toThrow(
        UnprocessableEntityException,
      );
      expect(dup.calls.patched.length + redir.calls.patched.length).toBe(0);
      expect(dup.changes).toHaveLength(0);
      const plan = await dup.service.plan('owner', 'd1', GOOGLE);
      expect(plan.blocked).toMatch(/more than one SPF/);
    });
    it('refuses services that are not in the catalog (no arbitrary includes)', async () => {
      const t = await bound(build([SPF]));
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
      const t = await bound(build([heavy]));
      await expect(t.service.apply('owner', 'd1', GOOGLE)).rejects.toThrow(
        UnprocessableEntityException,
      );
      expect(t.calls.patched).toHaveLength(0);
    });
  });

  describe('verification after apply', () => {
    it('reports VERIFICATION_PENDING when Cloudflare does not show the new value', async () => {
      const t = await bound(build([SPF], { dropWrites: true }));
      const r = await t.service.apply('owner', 'd1', GOOGLE);
      expect(r.status).toBe('VERIFICATION_PENDING');
      expect(r.verification?.verified).toBe(false);
      expect(t.changes[0]).toMatchObject({ status: 'VERIFICATION_PENDING' });
      expect(t.changes[0].verified_at).toBeNull();
      expect(t.changes[0].error).toBeTruthy();
    });
    it('does not report VERIFIED if an unrelated record changed during the apply', async () => {
      const t = await bound(
        build([SPF, ...UNRELATED], { tamperUnrelated: true }),
      );
      const r = await t.service.apply('owner', 'd1', GOOGLE);
      expect(r.status).toBe('VERIFICATION_PENDING');
      expect(r.verification?.unrelatedUnchanged).toBe(false);
    });
    it('reports VERIFICATION_PENDING when Cloudflare cannot be re-read', async () => {
      const t = await bound(build([SPF]));
      let reads = 0;
      const real = t.api.listRecords as jest.Mock;
      const impl = real.getMockImplementation()!;
      real.mockImplementation(async (...a: any[]) => {
        if (++reads > 1) throw new CloudflareApiError(0, 'x', 'TIMEOUT');
        return impl(...a);
      });
      const r = await t.service.apply('owner', 'd1', GOOGLE);
      expect(r.status).toBe('VERIFICATION_PENDING');
      expect(t.changes[0].error).toMatch(/could not be re-read/);
    });
  });

  describe('public DNS propagation (informational)', () => {
    const NEW = 'v=spf1 include:mailgun.org include:_spf.google.com -all';
    it('reports NOT_YET when public DNS still serves nothing, yet stays VERIFIED', async () => {
      const t = await bound(build([SPF]));
      const r = await t.service.apply('owner', 'd1', GOOGLE);
      expect(r.status).toBe('VERIFIED');
      expect(r.verification?.publicDns).toBe('NOT_YET');
    });
    it('reports MATCHES once public DNS serves the new value', async () => {
      const t = await bound(
        build([SPF], { publicTxt: { 'shop.example': [NEW] } }),
      );
      const r = await t.service.apply('owner', 'd1', GOOGLE);
      expect(r.verification?.publicDns).toBe('MATCHES');
    });
    it('reports UNKNOWN (not a failure) when the resolver itself breaks', async () => {
      const t = await bound(build([SPF], { publicTxt: 'error' }));
      const r = await t.service.apply('owner', 'd1', GOOGLE);
      expect(r.status).toBe('VERIFIED');
      expect(r.verification?.publicDns).toBe('UNKNOWN');
    });
    it('compares chunks and quoting the way resolvers return them', () => {
      const c = {
        op: 'update' as const,
        type: 'TXT',
        name: 'a.example',
        recordId: 'r',
        before: 'x',
        after: 'v=spf1 -all',
      };
      expect(
        comparePublicDns([c], new Map([['TXT a.example', ['"V=SPF1 -all"']]])),
      ).toBe('MATCHES');
      expect(
        comparePublicDns([c], new Map([['TXT a.example', ['v=spf1 +all']]])),
      ).toBe('NOT_YET');
      expect(comparePublicDns([c], new Map())).toBe('UNKNOWN');
    });
  });

  describe('Cloudflare failures', () => {
    it('maps a denied write to a clear 422, records FAILED and leaks no upstream text', async () => {
      const t = await bound(build([SPF], { writeFail: { status: 403 } }));
      let err: any;
      try {
        await t.service.apply('owner', 'd1', GOOGLE);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      expect(err.message).toMatch(/Zone → DNS → Edit/);
      expect(err.message).not.toMatch(/upstream detail/);
      expect(t.changes[0]).toMatchObject({ status: 'FAILED' });
      expect(JSON.stringify(t.changes[0])).not.toMatch(/upstream detail/);
      expect(t.audits.at(-1)).toMatchObject({
        action: 'cloudflare.dns_fix_failed',
      });
      expect(t.api.updateRecordContent).toHaveBeenCalledTimes(1); // never retried
    });
    it('does not retry a rejected write', async () => {
      const t = await bound(build([SPF], { writeFail: { status: 400 } }));
      await expect(t.service.apply('owner', 'd1', GOOGLE)).rejects.toThrow(
        UnprocessableEntityException,
      );
      expect(t.api.updateRecordContent).toHaveBeenCalledTimes(1);
    });
    it('a write timeout that did not apply is FAILED, not silently retried', async () => {
      const t = await bound(
        build([SPF], { writeFail: { status: 0, kind: 'TIMEOUT' } }),
      );
      await expect(t.service.apply('owner', 'd1', GOOGLE)).rejects.toThrow(
        BadGatewayException,
      );
      expect(t.changes[0].status).toBe('FAILED');
      expect(t.api.updateRecordContent).toHaveBeenCalledTimes(1);
      expect(t.records.find((r) => r.id === 'rec-spf')!.content).toBe(
        SPF.content,
      );
    });
    it('a write whose response was lost but which applied is detected and VERIFIED', async () => {
      const t = await bound(build([SPF], { writeAppliedButLost: true }));
      const r = await t.service.apply('owner', 'd1', GOOGLE);
      expect(r.status).toBe('VERIFIED');
      expect(t.api.updateRecordContent).toHaveBeenCalledTimes(1);
    });
    it('maps rate limits and timeouts on reads', async () => {
      const limited = await bound(build([SPF]));
      (limited.api.listRecords as jest.Mock).mockRejectedValueOnce(
        new CloudflareApiError(429, 'slow down'),
      );
      await expect(
        limited.service.plan('owner', 'd1', GOOGLE),
      ).rejects.toMatchObject({ status: 429 });
      const slow = await bound(build([SPF]));
      (slow.api.listRecords as jest.Mock).mockRejectedValueOnce(
        new CloudflareApiError(0, 'x', 'TIMEOUT'),
      );
      await expect(slow.service.plan('owner', 'd1', GOOGLE)).rejects.toThrow(
        GatewayTimeoutException,
      );
      const down = await bound(build([SPF]));
      (down.api.listRecords as jest.Mock).mockRejectedValueOnce(
        new CloudflareApiError(500, 'boom'),
      );
      await expect(down.service.plan('owner', 'd1', GOOGLE)).rejects.toThrow(
        BadGatewayException,
      );
    });
    it('throttles applying before any Cloudflare write', async () => {
      const t = await bound(build([SPF]));
      (t.service as any).rateLimit = {
        consume: async () => ({ allowed: false, retryAfterSeconds: 5 }),
      };
      await expect(
        t.service.apply('owner', 'd1', GOOGLE),
      ).rejects.toMatchObject({ status: 429 });
      expect(t.calls.patched).toHaveLength(0);
    });
  });

  describe('duplicate and concurrent applies', () => {
    it('lets exactly one of two simultaneous applies write; the other gets 409', async () => {
      const t = await bound(build([SPF]));
      const results = await Promise.allSettled([
        t.service.apply('owner', 'd1', GOOGLE),
        t.service.apply('admin', 'd1', GOOGLE),
      ]);
      const ok = results.filter((r) => r.status === 'fulfilled');
      const bad = results.filter((r) => r.status === 'rejected');
      expect(ok).toHaveLength(1);
      expect(bad).toHaveLength(1);
      expect((bad[0] as PromiseRejectedResult).reason).toBeInstanceOf(
        ConflictException,
      );
      expect(t.calls.patched).toHaveLength(1);
      expect(
        t.records.filter((r) => r.content.includes('v=spf1')),
      ).toHaveLength(1);
    });
    it('an interrupted (stale) in-flight apply does not block the domain forever', async () => {
      const t = await bound(
        build([SPF], {
          changes: [
            {
              id: 'old',
              domain_id: 'd1',
              status: 'PENDING',
              created_at: new Date(Date.now() - 10 * 60_000),
            },
          ],
        }),
      );
      const r = await t.service.apply('owner', 'd1', GOOGLE);
      expect(r.status).toBe('VERIFIED');
      expect(t.changes.find((c) => c.id === 'old')!.status).toBe(
        'VERIFICATION_PENDING',
      );
    });
    it('a fresh in-flight apply blocks a new one', async () => {
      const t = await bound(
        build([SPF], {
          changes: [
            {
              id: 'live',
              domain_id: 'd1',
              status: 'PENDING',
              created_at: new Date(),
            },
          ],
        }),
      );
      await expect(t.service.apply('owner', 'd1', GOOGLE)).rejects.toThrow(
        /already in progress/,
      );
      expect(t.calls.patched).toHaveLength(0);
    });
  });

  describe('fixes list', () => {
    it('omits hosted fixes when HOSTED_DNS_ENABLED is false', async () => {
      const t = await bound(build([SPF]));
      (t.prisma.hosted_dns_records.findMany as jest.Mock).mockResolvedValue([]);
      const f = await t.service.fixes('viewer', 'd1');
      expect(f.fixes.map((x) => x.action)).toEqual(['SPF_ADD_SERVICE']);
      expect(f.services.map((s) => s.key)).toContain('google');
    });
    it('lists supported fixes and marks hosted fixes unavailable without hosted records when hosted DNS is enabled', async () => {
      const t = await bound(
        build([SPF], { cfg: { HOSTED_DNS_ENABLED: true } }),
      );
      (t.prisma.hosted_dns_records.findMany as jest.Mock).mockResolvedValue([]);
      const f = await t.service.fixes('viewer', 'd1');
      expect(f.fixes.map((x) => x.action)).toEqual([
        'SPF_ADD_SERVICE',
        'SPF_USE_HOSTED',
        'DMARC_USE_HOSTED',
      ]);
      expect(f.fixes[1]).toMatchObject({
        available: false,
        unavailableReason: expect.any(String),
      });
      expect(f.services.map((s) => s.key)).toContain('google');
    });
    it('recommends the fix for a failing scan check', async () => {
      const t = await bound(
        build([SPF], { cfg: { HOSTED_DNS_ENABLED: true } }),
      );
      (t.prisma.domains.findFirst as jest.Mock).mockResolvedValueOnce({
        id: 'd1',
        last_scan_id: 's1',
      });
      (t.prisma.scan_checks.findMany as jest.Mock).mockResolvedValue([
        { check_type: 'SPF', status: 'FAIL' },
        { check_type: 'DMARC', status: 'PASS' },
      ]);
      const f = await t.service.fixes('owner', 'd1');
      expect(
        f.fixes.find((x) => x.action === 'SPF_ADD_SERVICE')!.recommended,
      ).toBe(true);
      expect(
        f.fixes.find((x) => x.action === 'DMARC_USE_HOSTED')!.recommended,
      ).toBe(false);
    });
  });

  describe('hosted record fixes', () => {
    it('SPF_USE_HOSTED replaces only the SPF record with a redirect to our host', async () => {
      const t = await bound(build([SPF, ...UNRELATED]));
      const r = await t.service.apply('owner', 'd1', {
        action: 'SPF_USE_HOSTED',
      });
      expect(r.status).toBe('VERIFIED');
      expect(t.calls.patched).toEqual([
        {
          id: 'rec-spf',
          content: 'v=spf1 redirect=0f0e0d0c0b0a09080706._spf.hosted.dp.test',
        },
      ]);
    });
    it('DMARC_USE_HOSTED creates the _dmarc CNAME, and refuses to coexist with a TXT record', async () => {
      const t = await bound(build([]));
      const r = await t.service.apply('owner', 'd1', {
        action: 'DMARC_USE_HOSTED',
      });
      expect(r.status).toBe('VERIFIED');
      expect(t.calls.created).toEqual([
        {
          type: 'CNAME',
          name: '_dmarc.shop.example',
          content: 'a1b2c3d4e5f6a7b8c9d0._dmarc.hosted.dp.test',
        },
      ]);
      const blocked = await bound(
        build([
          {
            id: 'r',
            type: 'TXT',
            name: '_dmarc.shop.example',
            content: 'v=DMARC1; p=none',
          },
        ]),
      );
      await expect(
        blocked.service.apply('owner', 'd1', { action: 'DMARC_USE_HOSTED' }),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(blocked.calls.created).toHaveLength(0);
    });
    it('requires the hosted record to exist first', async () => {
      const t = await bound(build([]));
      t.prisma.hosted_dns_records.findUnique = jest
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

  describe('verifyApplied (pure)', () => {
    const upd = {
      op: 'update' as const,
      type: 'TXT',
      name: 'shop.example',
      recordId: 'a',
      before: 'v=spf1 -all',
      after: 'v=spf1 include:g.example -all',
    };
    const rec = (id: string, content: string, type = 'TXT') => ({
      id,
      type,
      name: 'shop.example',
      content,
    });
    it('verifies an in-place update despite quotes and case differences', () => {
      const r = verifyApplied(
        [upd],
        [rec('a', 'v=spf1 -all'), rec('b', 'other')],
        [rec('a', '"V=SPF1 include:g.example -all"'), rec('b', 'other')],
      );
      expect(r).toMatchObject({ verified: true, unrelatedUnchanged: true });
    });
    it('flags an old value, a second SPF record and a changed neighbour', () => {
      expect(
        verifyApplied(
          [upd],
          [rec('a', 'v=spf1 -all')],
          [rec('a', 'v=spf1 -all')],
        ).verified,
      ).toBe(false);
      expect(
        verifyApplied(
          [upd],
          [rec('a', 'v=spf1 -all')],
          [rec('a', upd.after), rec('c', 'v=spf1 include:x.example -all')],
        ),
      ).toMatchObject({ verified: false, unrelatedUnchanged: false });
      expect(
        verifyApplied(
          [upd],
          [rec('a', 'v=spf1 -all'), rec('b', 'keep')],
          [rec('a', upd.after), rec('b', 'tampered')],
        ).unrelatedUnchanged,
      ).toBe(false);
    });
    it('verifies a create exactly once', () => {
      const c = {
        op: 'create' as const,
        type: 'TXT',
        name: 'shop.example',
        after: 'v=spf1 ~all',
      };
      expect(verifyApplied([c], [], [rec('n', 'v=spf1 ~all')]).verified).toBe(
        true,
      );
      expect(verifyApplied([c], [], []).verified).toBe(false);
      expect(
        verifyApplied(
          [c],
          [],
          [rec('n', 'v=spf1 ~all'), rec('m', 'v=spf1 ~all')],
        ).verified,
      ).toBe(false);
    });
  });
});

describe('Cloudflare upgrade: new actions, rollback, OAuth, background verification', () => {
  const POLICY = {
    action: 'DMARC_SET_POLICY',
    params: { policy: 'quarantine', rua: 'dmarc@shop.example' },
  } as const;

  describe('expanded fix actions', () => {
    it('DMARC_SET_POLICY refuses quarantine/reject without readiness evidence, but allows p=none', async () => {
      const t = await bound(build([]));
      t.readinessRow.v = null;
      await expect(
        t.service.apply('owner', 'd1', POLICY as any),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(t.calls.created).toHaveLength(0);
      t.readinessRow.v = {
        status: 'READY_FOR_QUARANTINE',
        computed_at: new Date(),
      };
      await expect(
        t.service.apply('owner', 'd1', {
          action: 'DMARC_SET_POLICY',
          params: { policy: 'reject' },
        } as any),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      t.readinessRow.v = null;
      const ok = await t.service.apply('owner', 'd1', {
        action: 'DMARC_SET_POLICY',
        params: { policy: 'none', rua: 'dmarc@shop.example' },
      } as any);
      expect(ok.status).toBe('VERIFIED');
    });

    it('DMARC_SET_POLICY creates a policy record when none exists and audits it', async () => {
      const t = await bound(build([]));
      const res = await t.service.apply('owner', 'd1', POLICY as any);
      expect(res.status).toBe('VERIFIED');
      expect(t.calls.created).toHaveLength(1);
      expect(t.calls.created[0]).toMatchObject({
        type: 'TXT',
        name: '_dmarc.shop.example',
        content: 'v=DMARC1; p=quarantine; rua=mailto:dmarc@shop.example',
      });
      expect(t.changes[0].action).toBe('DMARC_SET_POLICY');
    });

    it('DMARC_SET_POLICY updates only p= and keeps every other tag', async () => {
      const t = await bound(
        build([
          {
            id: 'rec-dmarc',
            type: 'TXT',
            name: '_dmarc.shop.example',
            content:
              '"v=DMARC1; p=none; pct=50; rua=mailto:old@shop.example; fo=1"',
          },
        ]),
      );
      await t.service.apply('owner', 'd1', {
        action: 'DMARC_SET_POLICY',
        params: { policy: 'reject' },
      } as any);
      expect(t.calls.patched).toEqual([
        {
          id: 'rec-dmarc',
          content:
            'v=DMARC1; p=reject; pct=50; rua=mailto:old@shop.example; fo=1',
        },
      ]);
    });

    it('DMARC_SET_POLICY refuses to touch a hosted DMARC CNAME', async () => {
      const t = await bound(
        build([
          {
            id: 'rec-c',
            type: 'CNAME',
            name: '_dmarc.shop.example',
            content: 'x.hosted.dp.test',
          },
        ]),
      );
      await expect(
        t.service.apply('owner', 'd1', POLICY as any),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(t.calls.created).toHaveLength(0);
    });

    it('DKIM_ADD_RECORD creates a CNAME at selector._domainkey', async () => {
      const t = await bound(build([]));
      const res = await t.service.apply('owner', 'd1', {
        action: 'DKIM_ADD_RECORD',
        params: {
          selector: 'S1',
          recordType: 'CNAME',
          value: 's1.domainkey.u123.wl.sendgrid.net.',
        },
      } as any);
      expect(res.status).toBe('VERIFIED');
      expect(t.calls.created[0]).toMatchObject({
        type: 'CNAME',
        name: 's1._domainkey.shop.example',
        content: 's1.domainkey.u123.wl.sendgrid.net',
      });
    });

    it('CUSTOM_DNS_RECORD adds an allowed record and refuses anything outside the allowlist', async () => {
      const t = await bound(build([]));
      const ok = await t.service.apply('owner', 'd1', {
        action: 'CUSTOM_DNS_RECORD',
        params: {
          recordType: 'TXT',
          name: '_mta-sts',
          value: 'v=STSv1; id=20261215',
        },
      } as any);
      expect(ok.status).toBe('VERIFIED');
      expect(t.calls.created[0].name).toBe('_mta-sts.shop.example');
      for (const params of [
        { recordType: 'TXT', name: 'www', value: 'hello' },
        { recordType: 'CNAME', name: '@', value: 'x.example.net' },
        { recordType: 'TXT', name: '@', value: 'v=spf1 +all' },
        { recordType: 'TXT', name: 'evil.other.com', value: 'x' },
        { recordType: 'MX', name: '@', value: 'mx.example.net' }, // priority missing
      ]) {
        await expect(
          t.service.apply('owner', 'd1', {
            action: 'CUSTOM_DNS_RECORD',
            params,
          } as any),
        ).rejects.toBeInstanceOf(UnprocessableEntityException);
      }
      expect(t.calls.created).toHaveLength(1);
    });

    it('rejects missing or malformed parameters before touching Cloudflare', async () => {
      const t = await bound(build([]));
      for (const req of [
        { action: 'DMARC_SET_POLICY' },
        { action: 'DMARC_SET_POLICY', params: { policy: 'reject; rua=x' } },
        {
          action: 'DMARC_SET_POLICY',
          params: { policy: 'none', rua: 'not-an-email' },
        },
        {
          action: 'DKIM_ADD_RECORD',
          params: { selector: 'a b', recordType: 'TXT' },
        },
      ]) {
        await expect(
          t.service.plan('owner', 'd1', req as any),
        ).rejects.toBeInstanceOf(UnprocessableEntityException);
      }
    });
  });

  describe('rollback', () => {
    it('restores the previous value, records its own history row and marks the original reverted', async () => {
      const t = await bound(build([SPF, ...UNRELATED]));
      const applied = await t.service.apply('owner', 'd1', GOOGLE);
      expect(applied.status).toBe('VERIFIED');
      const before = (await t.service.history('owner', 'd1'))[0];
      expect(before.canRollback).toBe(true);

      const undo = await t.service.rollback(
        'owner',
        'd1',
        applied.id as string,
      );
      expect(undo.status).toBe('VERIFIED');
      expect(t.records.find((r) => r.id === 'rec-spf')?.content).toBe(
        'v=spf1 include:mailgun.org -all',
      );
      const rows = await t.service.history('owner', 'd1');
      const orig = rows.find((r) => r.id === applied.id)!;
      const rb = rows.find((r) => r.id === undo.id)!;
      expect(orig.revertedAt).toBeInstanceOf(Date);
      expect(orig.revertedByChangeId).toBe(undo.id);
      expect(orig.canRollback).toBe(false);
      expect(rb.isRollback).toBe(true);
      expect(rb.canRollback).toBe(false);
      expect(t.audits.map((a) => a.action)).toContain(
        'cloudflare.dns_fix_rolled_back',
      );
    });

    it('removes a record the change created, and only that record', async () => {
      const t = await bound(build([...UNRELATED]));
      const applied = await t.service.apply('owner', 'd1', POLICY as any);
      await t.service.rollback('owner', 'd1', applied.id as string);
      expect(t.calls.deleted).toHaveLength(1);
      expect(t.records.some((r) => r.name === '_dmarc.shop.example')).toBe(
        false,
      );
      expect(t.records.filter((r) => r.name === 'shop.example')).toHaveLength(
        2,
      );
    });

    it('refuses when the record was edited after the change (never overwrites later work)', async () => {
      const t = await bound(build([SPF, ...UNRELATED]));
      const applied = await t.service.apply('owner', 'd1', GOOGLE);
      t.records.find((r) => r.id === 'rec-spf')!.content =
        'v=spf1 include:someone-else.example -all';
      const writes = t.api.updateRecordContent as jest.Mock;
      const before = writes.mock.calls.length;
      await expect(
        t.service.rollback('owner', 'd1', applied.id as string),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(writes.mock.calls).toHaveLength(before);
    });

    it('cannot be repeated, cannot undo a rollback, and needs an applied change', async () => {
      const t = await bound(build([SPF, ...UNRELATED]));
      const applied = await t.service.apply('owner', 'd1', GOOGLE);
      const undo = await t.service.rollback(
        'owner',
        'd1',
        applied.id as string,
      );
      await expect(
        t.service.rollback('owner', 'd1', applied.id as string),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        t.service.rollback('owner', 'd1', undo.id as string),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        t.service.rollback(
          'owner',
          'd1',
          '00000000-0000-4000-8000-000000000000',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('is owner/admin only and isolated per workspace', async () => {
      const t = await bound(build([SPF, ...UNRELATED]));
      const applied = await t.service.apply('owner', 'd1', GOOGLE);
      for (const user of ['member', 'viewer']) {
        await expect(
          t.service.rollback(user, 'd1', applied.id as string),
        ).rejects.toBeInstanceOf(ForbiddenException);
      }
      await expect(
        t.service.rollback('outsider', 'd1', applied.id as string),
      ).rejects.toBeDefined();
      expect(
        (await t.service.rollback('admin', 'd1', applied.id as string)).status,
      ).toBe('VERIFIED');
    });
  });

  describe('background verification', () => {
    it('queues a bounded, idempotent re-check when a change cannot be confirmed', async () => {
      const queue = { add: jest.fn(async () => undefined) };
      const t = await bound(
        build([SPF, ...UNRELATED], { dropWrites: true, queue }),
      );
      const res = await t.service.apply('owner', 'd1', GOOGLE);
      expect(res.status).toBe('VERIFICATION_PENDING');
      expect(queue.add).toHaveBeenCalledTimes(1);
      const [name, payload, opts] = queue.add.mock.calls[0] as unknown as [
        string,
        any,
        any,
      ];
      expect(name).toBe('cloudflare.verify-change');
      expect(opts).toMatchObject({
        jobId: `cf-verify-${res.id}`,
        attempts: 6,
        backoff: { type: 'exponential' },
      });
      expect(JSON.stringify(payload)).not.toMatch(/token|secret|ciphertext/i);
      expect(payload).toMatchObject({ changeId: res.id, domainId: 'd1' });
    });

    it('does not queue anything for a verified change or fail the request when the queue is down', async () => {
      const queue = { add: jest.fn(async () => undefined) };
      const ok = await bound(build([SPF, ...UNRELATED], { queue }));
      await ok.service.apply('owner', 'd1', GOOGLE);
      expect(queue.add).not.toHaveBeenCalled();
      const down = {
        add: jest.fn(async () => {
          throw new Error('redis down');
        }),
      };
      const t = await bound(
        build([SPF, ...UNRELATED], { dropWrites: true, queue: down }),
      );
      await expect(
        t.service.apply('owner', 'd1', GOOGLE),
      ).resolves.toMatchObject({
        status: 'VERIFICATION_PENDING',
      });
    });

    async function pending(extra: Parameters<typeof build>[1] = {}) {
      const alerts = { notifyAdmins: jest.fn(async () => undefined) };
      const t = await bound(
        build([SPF, ...UNRELATED], { dropWrites: true, alerts, ...extra }),
      );
      const res = await t.service.apply('owner', 'd1', GOOGLE);
      return { t, alerts, id: res.id as string };
    }

    it('marks the change VERIFIED once Cloudflare and public DNS show it', async () => {
      const wanted = 'v=spf1 include:mailgun.org include:_spf.google.com -all';
      const { t, id } = await pending({
        publicTxt: { 'shop.example': [wanted] },
      });
      expect(t.changes.find((c) => c.id === id).changes[0].after).toBe(wanted);
      t.records.find((r) => r.id === 'rec-spf')!.content = wanted;
      await expect(t.service.recheckChange(id, { final: false })).resolves.toBe(
        'VERIFIED',
      );
      const row = t.changes.find((c) => c.id === id);
      expect(row.status).toBe('VERIFIED');
      expect(row.verified_at).toBeInstanceOf(Date);
      expect(row.error).toBeNull();
    });

    it('asks for a retry while not yet visible, then fails and notifies on the last attempt', async () => {
      const { t, alerts, id } = await pending();
      await expect(t.service.recheckChange(id, { final: false })).resolves.toBe(
        'RETRY',
      );
      expect(t.changes.find((c) => c.id === id).status).toBe(
        'VERIFICATION_PENDING',
      );
      expect(alerts.notifyAdmins).not.toHaveBeenCalled();
      await expect(t.service.recheckChange(id, { final: true })).resolves.toBe(
        'FAILED',
      );
      expect(t.changes.find((c) => c.id === id).status).toBe('FAILED');
      expect(alerts.notifyAdmins).toHaveBeenCalledTimes(1);
      expect(alerts.notifyAdmins).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 'ws-a',
          type: 'DNS_CHANGE_VERIFICATION_FAILED',
          dedupeSeed: `verify-failed:${id}`,
        }),
      );
    });

    it('is idempotent: a resolved change is skipped and never notified again', async () => {
      const { t, alerts, id } = await pending();
      await t.service.recheckChange(id, { final: true });
      await expect(t.service.recheckChange(id, { final: true })).resolves.toBe(
        'SKIPPED',
      );
      await expect(
        t.service.recheckChange('does-not-exist', { final: true }),
      ).resolves.toBe('SKIPPED');
      expect(alerts.notifyAdmins).toHaveBeenCalledTimes(1);
    });

    it('fails permanently when the zone binding changed or Cloudflare was disconnected', async () => {
      const { t, id } = await pending();
      await t.service.disconnect('owner', 'ws-a');
      await expect(t.service.recheckChange(id, { final: false })).resolves.toBe(
        'FAILED',
      );
    });
  });

  describe('OAuth', () => {
    const OAUTH_TOKENS = {
      accessToken: 'oauth-access-token-0123456789',
      refreshToken: 'oauth-refresh-token-0123456789',
      expiresInSeconds: 3600,
    };
    function oauthEnv(over: { enabled?: boolean } = {}) {
      const store = new Map<string, { v: string; ttl: number }>();
      const redis = {
        getClient: () => ({
          set: jest.fn(
            async (k: string, v: string, _ex: string, ttl: number) => {
              store.set(k, { v, ttl });
              return 'OK';
            },
          ),
          getdel: jest.fn(async (k: string) => {
            const e = store.get(k);
            store.delete(k);
            return e?.v ?? null;
          }),
        }),
      };
      const oauth = {
        enabled: () => over.enabled ?? true,
        authorizeUrl: jest.fn(
          ({ state }: any) => `https://cf.test/oauth2/auth?state=${state}`,
        ),
        exchangeCode: jest.fn(async () => ({ ...OAUTH_TOKENS })),
        refresh: jest.fn(async () => ({
          accessToken: 'oauth-access-token-REFRESHED00',
          refreshToken: 'oauth-refresh-token-ROTATED000',
          expiresInSeconds: 3600,
        })),
      };
      const t = build([], { oauth, redis });
      const stateOf = (url: string) => new URL(url).searchParams.get('state')!;
      return { t, oauth, store, stateOf };
    }

    it('start stores a single-use, expiring state and returns the authorize URL', async () => {
      const { t, store, stateOf } = oauthEnv();
      const { url, expiresInSeconds } = await t.service.oauthStart(
        'owner',
        'ws-a',
        'Client A',
      );
      const state = stateOf(url);
      expect(state.length).toBeGreaterThanOrEqual(40);
      expect(expiresInSeconds).toBe(600);
      const saved = [...store.entries()][0];
      expect(saved[0]).toContain(state);
      expect(saved[1].ttl).toBe(600);
      expect(JSON.parse(saved[1].v)).toMatchObject({
        userId: 'owner',
        workspaceId: 'ws-a',
        label: 'Client A',
      });
    });

    it('is admin-only and unavailable when OAuth is not configured', async () => {
      const { t } = oauthEnv();
      await expect(
        t.service.oauthStart('member', 'ws-a'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      const off = oauthEnv({ enabled: false });
      await expect(
        off.t.service.oauthStart('owner', 'ws-a'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      const noKey = build([], {
        key: null,
        oauth: { enabled: () => true },
        redis: {},
      });
      await expect(
        noKey.service.oauthStart('owner', 'ws-a'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('callback exchanges the code, stores encrypted tokens and reports connected', async () => {
      const { t, oauth, stateOf } = oauthEnv();
      const { url } = await t.service.oauthStart('owner', 'ws-a');
      const res = await t.service.oauthCallback('owner', {
        code: 'abc',
        state: stateOf(url),
      });
      expect(res).toEqual({ status: 'connected', workspaceId: 'ws-a' });
      expect(oauth.exchangeCode).toHaveBeenCalledWith(
        'abc',
        expect.any(String),
      );
      const conn = t.getConn();
      expect(conn.auth_type).toBe('OAUTH');
      expect(conn.token_expires_at).toBeInstanceOf(Date);
      const stored = JSON.stringify(conn);
      expect(stored).not.toContain(OAUTH_TOKENS.accessToken);
      expect(stored).not.toContain(OAUTH_TOKENS.refreshToken);
      expect(
        openSecret(
          {
            ciphertext: conn.refresh_ciphertext,
            iv: conn.refresh_iv,
            tag: conn.refresh_tag,
          },
          Buffer.from(KEY, 'base64'),
        ),
      ).toBe(OAUTH_TOKENS.refreshToken);
      const status = await t.service.status('owner', 'ws-a');
      expect(status.connections[0]).toMatchObject({ authType: 'OAUTH' });
      expect(JSON.stringify(status)).not.toMatch(/oauth-(access|refresh)/);
      expect(
        t.audits.some(
          (a) =>
            a.action === 'cloudflare.connected' && a.after.authType === 'OAUTH',
        ),
      ).toBe(true);
    });

    it('rejects a replayed, forged, foreign or denied callback', async () => {
      const { t, oauth, stateOf } = oauthEnv();
      const { url } = await t.service.oauthStart('owner', 'ws-a');
      const state = stateOf(url);
      // someone else's session using the state
      expect(
        await t.service.oauthCallback('admin', { code: 'c', state }),
      ).toEqual({
        status: 'error',
        workspaceId: null,
        reason: 'invalid_state',
      });
      // the state was consumed by the attempt above: a replay by the owner fails too
      expect(
        (await t.service.oauthCallback('owner', { code: 'c', state })).status,
      ).toBe('error');
      expect(
        (await t.service.oauthCallback('owner', { code: 'c', state: 'forged' }))
          .status,
      ).toBe('error');
      expect(
        (await t.service.oauthCallback('owner', { code: 'c' })).status,
      ).toBe('error');
      expect(oauth.exchangeCode).not.toHaveBeenCalled();
      const again = await t.service.oauthStart('owner', 'ws-a');
      expect(
        (
          await t.service.oauthCallback('owner', {
            error: 'access_denied',
            state: stateOf(again.url),
          })
        ).status,
      ).toBe('denied');
      const scopeErr = await t.service.oauthStart('owner', 'ws-a');
      expect(
        await t.service.oauthCallback('owner', {
          error: 'invalid_scope',
          state: stateOf(scopeErr.url),
        }),
      ).toEqual({
        status: 'error',
        workspaceId: 'ws-a',
        reason: 'invalid_scope',
      });
      expect(t.getConn()).toBeNull();
    });

    it('refreshes an expiring access token, persists the rotated pair and uses the new token', async () => {
      const { t, oauth, stateOf } = oauthEnv();
      const { url } = await t.service.oauthStart('owner', 'ws-a');
      await t.service.oauthCallback('owner', {
        code: 'abc',
        state: stateOf(url),
      });
      t.getConn().token_expires_at = new Date(Date.now() + 5_000);
      await t.service.zonesFor('owner', 'd1');
      expect(oauth.refresh).toHaveBeenCalledWith(OAUTH_TOKENS.refreshToken);
      const used = (t.api.listZones as jest.Mock).mock.calls.at(-1)?.[0];
      expect(used).toBe('oauth-access-token-REFRESHED00');
      expect(t.getConn().token_expires_at.getTime()).toBeGreaterThan(
        Date.now() + 3_000_000,
      );
      expect(JSON.stringify(t.getConn())).not.toContain('REFRESHED00');
    });

    it('revokes the connection and asks to reconnect when the refresh token is rejected', async () => {
      const { t, oauth, stateOf } = oauthEnv();
      const { url } = await t.service.oauthStart('owner', 'ws-a');
      await t.service.oauthCallback('owner', {
        code: 'abc',
        state: stateOf(url),
      });
      oauth.refresh.mockRejectedValueOnce(
        new CloudflareOAuthError('no', 'REJECTED'),
      );
      t.getConn().token_expires_at = new Date(Date.now() - 1000);
      await expect(t.service.zonesFor('owner', 'd1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(t.getConn().status).toBe('REVOKED');
      expect(t.getConn().token_ciphertext).toBeNull();
      expect(t.getConn().refresh_ciphertext).toBeNull();
    });
  });

  describe('multiple connections', () => {
    it('requires a choice when several connections exist, and a bad id is not found', async () => {
      const t = await bound(build([]));
      const base = t.getConn();
      const two = [
        { ...base, id: 'conn-1', label: 'Primary', _count: { zones: 1 } },
        { ...base, id: 'conn-2', label: 'Client A', _count: { zones: 0 } },
      ];
      t.prisma.cloudflare_connections.findMany = jest.fn(async () => two);
      const status = await t.service.status('owner', 'ws-a');
      expect(status.connections.map((c: any) => c.label)).toEqual([
        'Primary',
        'Client A',
      ]);
      // zones: a bound domain implies its connection, so no ambiguity there
      await expect(t.service.zonesFor('owner', 'd1')).resolves.toMatchObject({
        connectionId: 'conn-1',
      });
      await expect(
        t.service.disconnect('owner', 'ws-a'),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        t.service.disconnect('owner', 'ws-a', 'conn-404'),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        t.service.selectZone('owner', 'd1', 'zone1', 'conn-404'),
      ).rejects.toBeInstanceOf(NotFoundException);
      const res = await t.service.disconnect('owner', 'ws-a', 'conn-2');
      expect(res.connected).toBe(true); // one is left
    });

    it('re-connecting with the same name replaces that connection instead of adding another', async () => {
      const t = build([]);
      await t.service.connect('owner', 'ws-a', TOKEN, 'Primary');
      await t.service.connect('owner', 'ws-a', TOKEN, 'primary');
      expect(t.prisma.cloudflare_connections.create).toHaveBeenCalledTimes(1);
      expect(t.prisma.cloudflare_connections.update).toHaveBeenCalledTimes(1);
      await expect(
        t.service.connect('owner', 'ws-a', TOKEN, 'x'.repeat(101)),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
