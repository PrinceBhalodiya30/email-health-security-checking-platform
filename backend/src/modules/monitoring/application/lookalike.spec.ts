/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await, @typescript-eslint/unbound-method */
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { NotificationsService } from '../../notifications/application/notifications.service';
import {
  LOOKALIKE_TARGET,
  generateLookalikeVariants,
} from './lookalike-generator';
import { LookalikeMonitorService } from './lookalike-monitor.service';

describe('look-alike variant generation (4.11)', () => {
  it('produces about 100 unique, valid variants across every category', () => {
    const v = generateLookalikeVariants('mystore-shop.co.uk');
    expect(v.length).toBeGreaterThanOrEqual(90);
    expect(v.length).toBeLessThanOrEqual(LOOKALIKE_TARGET);
    expect(new Set(v.map((x) => x.candidate)).size).toBe(v.length);
    expect(new Set(v.map((x) => x.kind))).toEqual(
      new Set(['TYPO', 'HOMOGLYPH', 'TLD_SWAP', 'HYPHEN', 'KEYWORD', 'OTHER']),
    );
    for (const x of v) {
      expect(x.candidate).toMatch(/^[a-z0-9-]+\.[a-z.]+$/);
      expect(x.candidate).not.toBe('mystore-shop.co.uk');
      expect(x.candidate.split('.')[0]).not.toMatch(/^-|-$/);
    }
  });
  it('reduces subdomains to the registrable domain and returns nothing for invalid input', () => {
    const v = generateLookalikeVariants('www.example.com');
    expect(v.some((x) => x.candidate === 'exmple.com')).toBe(true);
    expect(generateLookalikeVariants('localhost')).toEqual([]);
    expect(generateLookalikeVariants('co.uk')).toEqual([]);
  });
  it('is deterministic', () => {
    expect(generateLookalikeVariants('example.com')).toEqual(
      generateLookalikeVariants('example.com'),
    );
  });
});

describe('weekly look-alike sweep (4.11)', () => {
  const nx = () => Promise.reject(new DnsLookupError('NXDOMAIN', 'x'));
  function build(
    active: Record<string, { mx?: boolean; a?: boolean }>,
    priorSweep: boolean,
    existing: any[] = [],
  ) {
    const created: any[] = [];
    const alerts: any[] = [];
    const audits: any[] = [];
    const prisma = {
      domains: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'd1',
          name: 'shop.example',
          user_id: 'u1',
          workspace_id: 'ws',
        }),
      },
      monitoring_domains: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'm1',
          workspace_id: 'ws',
          subscription_id: 'sub',
          last_lookalike_scan_at: priorSweep ? new Date() : null,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      audit_logs: {
        create: jest.fn(async ({ data }: any) => audits.push(data)),
      },
      lookalike_domains: {
        // Known candidates first; the "pending alert" query (NEW, not yet alerted) sees what this
        // sweep just created.
        findMany: jest.fn(async ({ where }: any) =>
          where?.alert_sent_at === null
            ? created.filter((c) => c.alert_sent_at === null)
            : existing,
        ),
        create: jest.fn(async ({ data }: any) => created.push(data)),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({}),
      },
      alerts: {
        create: jest.fn(async ({ data }: any) => {
          alerts.push(data);
          return { id: 'a1' };
        }),
      },
    } as unknown as PrismaService;
    const resolver = {
      resolveMx: async (h: string) =>
        active[h]?.mx ? [{ exchange: 'mx.x', priority: 10 }] : nx(),
      resolveA: async (h: string) => (active[h]?.a ? ['203.0.113.9'] : nx()),
      resolveAaaa: async () => nx(),
    } as unknown as DnsResolver;
    const notifications = {
      dispatchAlertNotifications: jest.fn(),
    } as unknown as NotificationsService;
    return {
      service: new LookalikeMonitorService(prisma, resolver, notifications),
      created,
      alerts,
      audits,
      notifications,
    };
  }
  const hit = { 'shpo.example': { mx: true }, 'shop.net': { a: true } };

  it('first sweep records candidates as a baseline without alerting; detects email capability', async () => {
    const t = build(hit, false);
    const res = await t.service.scanDomain('d1');
    expect(res).toMatchObject({ outcome: 'completed', found: 2, newCount: 2 });
    expect(
      t.created.find((c) => c.candidate_domain === 'shpo.example'),
    ).toMatchObject({ has_mx: true, has_web: false, status: 'NEW' });
    expect(
      t.created.find((c) => c.candidate_domain === 'shop.net'),
    ).toMatchObject({ has_mx: false, has_web: true });
    expect(t.alerts).toHaveLength(0);
    expect(t.audits[0]).toMatchObject({
      action: 'lookalike.weekly_scan',
      entity_id: 'd1',
    });
  });

  it('later sweeps raise one digest alert for NEW candidates only', async () => {
    const t = build(hit, true);
    await t.service.scanDomain('d1');
    expect(t.alerts).toHaveLength(1);
    expect(t.alerts[0]).toMatchObject({
      type: 'LOOKALIKE_DOMAIN',
      severity: 'HIGH',
    });
    expect(t.notifications.dispatchAlertNotifications).toHaveBeenCalledTimes(1);
  });

  it('already-known candidates (including ignored/mine) never re-alert', async () => {
    const known = [
      { id: 'k1', candidate_domain: 'shpo.example', status: 'OWNED' },
      { id: 'k2', candidate_domain: 'shop.net', status: 'DISMISSED' },
    ];
    const t = build(hit, true, known);
    const res = await t.service.scanDomain('d1');
    expect(res.newCount).toBe(0);
    expect(t.alerts).toHaveLength(0);
    expect(t.created).toHaveLength(0);
  });

  it('a mostly-failing sweep throws (retry) instead of recording "nothing found"', async () => {
    const t = build({}, true);
    (t.service as any).resolver.resolveMx = () =>
      Promise.reject(new DnsLookupError('TIMEOUT', 't'));
    await expect(t.service.scanDomain('d1')).rejects.toThrow(/unreliable/);
    expect(t.audits).toHaveLength(0);
  });

  it('skips deleted or unverified domains', async () => {
    const t = build(hit, true);
    (t.service as any).prisma.domains.findFirst = jest
      .fn()
      .mockResolvedValue(null);
    await expect(t.service.scanDomain('d1')).resolves.toMatchObject({
      outcome: 'skipped_domain_unavailable',
    });
  });
});
