/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await */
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
  const prisma: any = {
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
      upsert: jest.fn(async ({ create, update }: any) => {
        conn = conn ? { ...conn, ...update } : { id: 'conn-1', ...create };
        return conn;
      }),
      update: jest.fn(async ({ data }: any) => {
        conn = { ...conn, ...data };
        return conn;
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
          if (
            c.domain_id === where.domain_id &&
            c.status === where.status &&
            c.created_at < where.created_at.lt
          ) {
            Object.assign(c, data);
          }
        }
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = changes.find((c) => c.id === where.id);
        Object.assign(row, data);
        return row;
      }),
      findMany: jest.fn(async () =>
        changes.map((c) => ({ ...c, applied_by: { email: 'o@x.test' } })),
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
      k === 'CLOUDFLARE_TOKEN_ENCRYPTION_KEY'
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
    service: new CloudflareService(
      prisma,
      access,
      config,
      hosted,
      api,
      resolver,
      rateLimit,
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
      const t = build([]);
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
    it('lists supported fixes and marks hosted fixes unavailable without hosted records', async () => {
      const t = await bound(build([SPF]));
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
      const t = await bound(build([SPF]));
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
