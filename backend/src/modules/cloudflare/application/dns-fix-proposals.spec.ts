/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any, @typescript-eslint/require-await */
import {
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { fakeAccess } from '../../workspaces/testing/fake-access';
import { CloudflareAlertsService } from './cloudflare-alerts.service';
import { DnsFixProposalsService } from './dns-fix-proposals.service';

const WS = 'ws-1';
const DOM = 'dom-1';
const changes = [
  { op: 'update', type: 'TXT', name: 'example.com', after: 'v=spf1 ~all' },
];

function setup(
  opts: {
    connected?: boolean;
    blocked?: string;
    noop?: boolean;
    zone?: boolean;
    pending?: boolean;
    /** Default true: an open paid Done for You job covers DOM. */
    paidJob?: boolean;
  } = {},
) {
  const rows: any[] = [];
  const audits: any[] = [];
  const alerts: any[] = [];
  const decorate = (r: any) => ({
    ...r,
    domain: { name: 'example.com' },
    workspace: { name: 'Acme' },
    requested_by: { email: 'a@b.c' },
  });
  // the real query also carries an OR search; the fake only honours plain fields
  const simpleWhere = (where: any) => {
    const rest = { ...(where ?? {}) };
    delete rest.OR;
    return rest;
  };
  const match = (r: any, where: any) =>
    Object.entries(where).every(([k, v]: [string, any]) => {
      if (v && typeof v === 'object' && 'lt' in v) return r[k] && r[k] < v.lt;
      if (v && typeof v === 'object' && 'in' in v) return v.in.includes(r[k]);
      if (v && typeof v === 'object' && 'not' in v) return r[k] !== v.not;
      return r[k] === v;
    });
  const job: any = {
    id: 'job-1',
    status: 'IN_PROGRESS',
    workspace_id: WS,
    domain_id: DOM,
    orders: { status: 'PAID' },
  };
  const jobMatches = (where: any) => {
    if (opts.paidJob === false) return false;
    if (where.id && where.id !== job.id) return false;
    if (where.domain_id && where.domain_id !== job.domain_id) return false;
    if (where.workspace_id && where.workspace_id !== job.workspace_id)
      return false;
    if (where.status?.notIn?.includes(job.status)) return false;
    if (
      where.orders?.status?.in &&
      !where.orders.status.in.includes(job.orders.status)
    )
      return false;
    return true;
  };
  const prisma: any = {
    service_jobs: {
      findFirst: jest.fn(async ({ where }: any) =>
        jobMatches(where) ? { id: job.id } : null,
      ),
      findMany: jest.fn(async () => (opts.paidJob === false ? [] : [job])),
    },
    domains: {
      findFirst: jest.fn(async ({ where }: any) =>
        where.id === DOM &&
        (where.workspace_id === undefined || where.workspace_id === WS)
          ? { id: DOM, verification_status: 'VERIFIED' }
          : null,
      ),
      findMany: jest.fn(async () => [
        {
          id: DOM,
          name: 'example.com',
          verification_status: 'VERIFIED',
          last_scan_id: 'scan-1',
        },
      ]),
    },
    dmarc_readiness_snapshots: {
      findFirst: jest.fn(async () => ({
        id: 'snap-1',
        status: 'READY_FOR_QUARANTINE',
        computed_at: new Date('2026-12-01T00:00:00Z'),
      })),
    },
    audit_logs: { create: jest.fn(async ({ data }: any) => audits.push(data)) },
    cloudflare_domain_zones: {
      findMany: jest.fn(async () =>
        opts.zone
          ? [{ domain_id: DOM, zone_name: 'example.com', connection_id: 'c1' }]
          : [],
      ),
    },
    cloudflare_connections: {
      findMany: jest.fn(async () => [
        { id: 'c1', workspace_id: WS, label: 'Primary Cloudflare' },
      ]),
    },
    scans: {
      findMany: jest.fn(async () => [
        {
          id: 'scan-1',
          score_total: 61,
          grade: 'C',
          created_at: new Date('2026-12-01T00:00:00Z'),
        },
      ]),
    },
    scan_checks: {
      findMany: jest.fn(async () => [
        {
          scan_id: 'scan-1',
          check_type: 'SPF',
          status: 'WARN',
          summary: 'SPF is weak',
        },
        {
          scan_id: 'scan-1',
          check_type: 'DMARC',
          status: 'FAIL',
          summary: 'No DMARC',
        },
      ]),
    },
    dns_records: {
      findMany: jest.fn(async () => [
        {
          scan_id: 'scan-1',
          query_name: 'example.com',
          record_type: 'TXT',
          answers: ['v=spf1 +all', 'google-site-verification=abc'],
        },
        {
          scan_id: 'scan-1',
          query_name: 's1._domainkey.example.com',
          record_type: 'TXT',
          answers: ['k=rsa; p=' + 'A'.repeat(400)],
        },
      ]),
    },
    alerts: {
      create: jest.fn(async ({ data }: any) => {
        alerts.push(data);
        return { id: `al-${alerts.length}` };
      }),
    },
    workspace_memberships: {
      findMany: jest.fn(async () => [
        { user_id: 'owner' },
        { user_id: 'admin' },
      ]),
    },
    dns_fix_proposals: {
      count: jest.fn(
        async ({ where }: any) =>
          rows.filter((r) => match(r, simpleWhere(where))).length,
      ),
      groupBy: jest.fn(async () => {
        const by: Record<string, number> = {};
        for (const r of rows) by[r.status] = (by[r.status] ?? 0) + 1;
        return Object.entries(by).map(([status, n]) => ({
          status,
          _count: { _all: n },
        }));
      }),
      create: jest.fn(async ({ data }: any) => {
        if (
          rows.some(
            (r) =>
              r.domain_id === data.domain_id &&
              ['REQUESTED', 'PROPOSED'].includes(r.status),
          )
        ) {
          throw new Prisma.PrismaClientKnownRequestError('dup', {
            code: 'P2002',
            clientVersion: 'x',
          });
        }
        const r = {
          id: `p${rows.length + 1}`,
          status: 'REQUESTED',
          decided_at: null,
          expires_at: null,
          action: null,
          service: null,
          plan: null,
          proposed_by_user_id: null,
          result_note: null,
          created_at: new Date(),
          updated_at: new Date(),
          applied_at: null,
          decided_by_user_id: null,
          applied_by_user_id: null,
          admin_apply_authorized_at: null,
          admin_apply_consent_version: null,
          ...data,
        };
        rows.push(r);
        return decorate(r);
      }),
      findMany: jest.fn(async ({ where, skip, take }: any) =>
        rows
          .filter((r) => match(r, simpleWhere(where)))
          .slice(skip ?? 0, take === undefined ? undefined : (skip ?? 0) + take)
          .map(decorate),
      ),
      findFirst: jest.fn(async ({ where }: any) => {
        const r = rows.find((x) => match(x, where));
        return r ? decorate(r) : null;
      }),
      findUnique: jest.fn(async ({ where }: any) => {
        const r = rows.find((x) => x.id === where.id);
        return r ? decorate(r) : null;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = rows.filter((r) => match(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const r = rows.find((x) => x.id === where.id);
        Object.assign(r, data);
        return decorate(r);
      }),
    },
  };
  const cloudflare: any = {
    isConnected: jest.fn(async () => opts.connected ?? true),
    planFor: jest.fn(async () => ({
      blocked: opts.blocked ?? null,
      changes: opts.noop ? [{ op: 'noop' }] : changes,
    })),
    applyFor: jest.fn(async () => ({
      applied: 1,
      status: opts.pending ? 'VERIFICATION_PENDING' : 'APPLIED',
      changes,
    })),
  };
  const notifications: any = {
    dispatchAlertNotifications: jest.fn(async () => undefined),
  };
  const { access } = fakeAccess(
    {
      owner: [{ workspaceId: WS, role: 'OWNER' }],
      admin: [{ workspaceId: WS, role: 'ADMIN' }],
      member: [{ workspaceId: WS, role: 'MEMBER' }],
      viewer: [{ workspaceId: WS, role: 'VIEWER' }],
      outsider: [{ workspaceId: 'other', role: 'OWNER' }],
    },
    [
      {
        id: DOM,
        name: 'example.com',
        workspace_id: WS,
        verification_status: 'VERIFIED',
      },
    ],
  );
  const alertsService = new CloudflareAlertsService(prisma, notifications);
  const svc = new DnsFixProposalsService(
    prisma,
    access,
    cloudflare,
    alertsService,
  );
  return { svc, rows, audits, alerts, cloudflare, notifications, job };
}

async function proposed(s: ReturnType<typeof setup>) {
  const r = await s.svc.request('member', DOM, 'please help');
  await s.svc.adminPropose('staff', r.id, { action: 'SPF_USE_HOSTED' });
  return r.id;
}

describe('DnsFixProposalsService', () => {
  it('lets a member request help but not a viewer or outsider', async () => {
    const s = setup();
    await expect(
      s.svc.request('viewer', DOM, undefined),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      s.svc.request('outsider', DOM, undefined),
    ).rejects.toBeInstanceOf(NotFoundException);
    const r = await s.svc.request('member', DOM, ' hi ');
    expect(r.status).toBe('REQUESTED');
    expect(s.audits.map((a) => a.action)).toContain('dns_fix.requested');
  });

  it('allows only one open request per domain', async () => {
    const s = setup();
    await s.svc.request('member', DOM, undefined);
    await expect(s.svc.request('owner', DOM, undefined)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('staff proposal stores the plan, notifies owners/admins with deduped alerts and never exposes a token', async () => {
    const s = setup();
    const id = await proposed(s);
    expect(s.rows[0].status).toBe('PROPOSED');
    expect(s.rows[0].expires_at.getTime()).toBeGreaterThan(
      Date.now() + 6 * 86_400_000,
    );
    expect(s.alerts).toHaveLength(2);
    expect(new Set(s.alerts.map((a) => a.dedupe_key)).size).toBe(2);
    expect(s.alerts[0].type).toBe('DNS_FIX_PROPOSED');
    const out = JSON.stringify(await s.svc.adminList({}));
    expect(out).not.toMatch(/token|ciphertext/i);
    expect(id).toBeTruthy();
  });

  it('refuses to propose when Cloudflare is not connected, blocked, or nothing to change', async () => {
    const a = setup({ connected: false });
    const r1 = await a.svc.request('member', DOM, undefined);
    await expect(
      a.svc.adminPropose('staff', r1.id, { action: 'SPF_USE_HOSTED' }),
    ).rejects.toBeInstanceOf(ConflictException);
    const b = setup({ blocked: 'nope' });
    const r2 = await b.svc.request('member', DOM, undefined);
    await expect(
      b.svc.adminPropose('staff', r2.id, { action: 'SPF_USE_HOSTED' }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    const c = setup({ noop: true });
    const r3 = await c.svc.request('member', DOM, undefined);
    await expect(
      c.svc.adminPropose('staff', r3.id, { action: 'SPF_USE_HOSTED' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      c.svc.adminPropose('staff', 'missing', { action: 'SPF_USE_HOSTED' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('only owner/admin can approve; approval applies with the proposal plan and audits', async () => {
    const s = setup();
    const id = await proposed(s);
    await expect(s.svc.approve('member', WS, id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(s.svc.approve('outsider', WS, id)).rejects.toBeDefined();
    const done = await s.svc.approve('admin', WS, id);
    expect(done.status).toBe('APPLIED');
    expect(done.appliedByStaff).toBe(false);
    expect(s.cloudflare.applyFor).toHaveBeenCalledWith(
      WS,
      DOM,
      expect.objectContaining({ action: 'SPF_USE_HOSTED' }),
      { userId: 'admin', proposalId: id, proposedBy: 'staff' },
      changes,
    );
    expect(s.audits.map((a) => a.action)).toContain(
      'dns_fix.approved_and_applied',
    );
  });

  it('cannot be approved twice (atomic claim)', async () => {
    const s = setup();
    const id = await proposed(s);
    await s.svc.approve('owner', WS, id);
    await expect(s.svc.approve('owner', WS, id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(s.cloudflare.applyFor).toHaveBeenCalledTimes(1);
  });

  it('expired proposals cannot be approved', async () => {
    const s = setup();
    const id = await proposed(s);
    s.rows[0].expires_at = new Date(Date.now() - 1000);
    await expect(s.svc.approve('owner', WS, id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(s.rows[0].status).toBe('EXPIRED');
    expect(s.cloudflare.applyFor).not.toHaveBeenCalled();
  });

  it('stale DNS marks the proposal EXPIRED; other failures mark FAILED', async () => {
    const s = setup();
    const id = await proposed(s);
    s.cloudflare.applyFor.mockRejectedValueOnce(
      new ConflictException('changed'),
    );
    await expect(s.svc.approve('owner', WS, id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(s.rows[0].status).toBe('EXPIRED');

    const t = setup();
    const id2 = await proposed(t);
    t.cloudflare.applyFor.mockRejectedValueOnce(new Error('boom'));
    await expect(t.svc.approve('owner', WS, id2)).rejects.toThrow('boom');
    expect(t.rows[0].status).toBe('FAILED');
  });

  it('owner can reject, staff can close, closed items stay closed', async () => {
    const s = setup();
    const id = await proposed(s);
    await expect(s.svc.reject('viewer', WS, id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect((await s.svc.reject('owner', WS, id)).status).toBe('REJECTED');
    await expect(s.svc.reject('owner', WS, id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const t = setup();
    const r = await t.svc.request('member', DOM, undefined);
    expect(
      (await t.svc.adminClose('staff', r.id, 'done manually')).status,
    ).toBe('CLOSED');
    await expect(
      t.svc.adminClose('staff', r.id, undefined),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('admin list is enriched with domain, Cloudflare and scan context, paginated, and leaks nothing secret', async () => {
    const s = setup({ zone: true });
    const id = await proposed(s);
    const list = await s.svc.adminList({ page: 1, pageSize: 10 });
    expect(list.total).toBe(1);
    expect(list.page).toBe(1);
    expect(list.pageSize).toBe(10);
    expect(list.counts).toEqual({ PROPOSED: 1 });
    const item = list.items[0];
    expect(item.id).toBe(id);
    expect(item.domainVerified).toBe(true);
    expect(item.cloudflare).toEqual({
      connected: true,
      connectionCount: 1,
      connectionLabel: 'Primary Cloudflare',
      zoneBound: true,
      zoneName: 'example.com',
    });
    expect(item.scan?.score).toBe(61);
    const spf = item.scan?.checks.find((c) => c.type === 'SPF');
    expect(spf?.status).toBe('WARN');
    expect(spf?.records).toEqual(['v=spf1 +all']);
    const dkim = item.scan?.checks.find((c) => c.type === 'DKIM');
    expect(dkim?.records[0].length).toBeLessThan(260); // long keys are shortened
    expect(JSON.stringify(list)).not.toMatch(/token|ciphertext|secret/i);
  });

  it('admin list filters by status, caps the page size and reports counts', async () => {
    const s = setup();
    await s.svc.request('member', DOM, undefined);
    expect((await s.svc.adminList({ status: 'PROPOSED' })).items).toHaveLength(
      0,
    );
    expect((await s.svc.adminList({ status: 'REQUESTED' })).items).toHaveLength(
      1,
    );
    expect((await s.svc.adminList({ pageSize: 9999 })).pageSize).toBe(50);
    expect((await s.svc.adminList({ page: 0 })).page).toBe(1);
  });

  it('stores validated parameters with the plan and replays them on approval', async () => {
    const s = setup();
    s.cloudflare.planFor.mockResolvedValueOnce({
      blocked: null,
      params: { policy: 'quarantine', rua: 'mailto:dmarc@example.com' },
      changes,
    });
    const r = await s.svc.request('member', DOM, undefined);
    await s.svc.adminPropose('staff', r.id, {
      action: 'DMARC_SET_POLICY',
      params: { policy: 'quarantine', rua: 'dmarc@example.com' },
    });
    expect(s.rows[0].plan).toEqual({
      params: { policy: 'quarantine', rua: 'mailto:dmarc@example.com' },
      changes,
      enforcement: {
        policy: 'quarantine',
        snapshotId: 'snap-1',
        readinessStatus: 'READY_FOR_QUARANTINE',
        computedAt: '2026-12-01T00:00:00.000Z',
      },
    });
    // Enforcement needs an explicit approval naming the policy and the evidence.
    await expect(s.svc.approve('owner', WS, r.id)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    await expect(
      s.svc.approve('owner', WS, r.id, {
        policy: 'reject',
        snapshotId: 'snap-1',
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(s.cloudflare.applyFor).not.toHaveBeenCalled();
    await s.svc.approve('owner', WS, r.id, {
      policy: 'quarantine',
      snapshotId: 'snap-1',
    });
    expect(s.audits.map((a) => a.action)).toContain(
      'dns_fix.dmarc_enforcement_approved',
    );
    expect(s.cloudflare.applyFor).toHaveBeenCalledWith(
      WS,
      DOM,
      {
        action: 'DMARC_SET_POLICY',
        service: undefined,
        params: { policy: 'quarantine', rua: 'mailto:dmarc@example.com' },
      },
      expect.any(Object),
      changes,
    );
  });

  it('list is visible to viewers but not outsiders', async () => {
    const s = setup();
    await s.svc.request('member', DOM, undefined);
    expect(await s.svc.list('viewer', WS)).toHaveLength(1);
    await expect(s.svc.list('outsider', WS)).rejects.toBeDefined();
  });
});

describe('DnsFixProposalsService.adminPreview', () => {
  it('returns the exact plan without saving, notifying or changing status', async () => {
    const s = setup();
    const r = await s.svc.request('member', DOM, undefined);
    const out = await s.svc.adminPreview(r.id, { action: 'SPF_USE_HOSTED' });
    expect(out.changes).toEqual(changes);
    expect(s.rows[0].status).toBe('REQUESTED');
    expect(s.rows[0].plan).toBeNull();
    expect(s.alerts).toHaveLength(0);
    expect(s.audits).toHaveLength(1); // only the customer's request
    expect(JSON.stringify(out)).not.toMatch(/token|ciphertext/i);
  });

  it('refuses closed requests, missing requests and customers without Cloudflare', async () => {
    const s = setup();
    const r = await s.svc.request('member', DOM, undefined);
    await s.svc.adminClose('staff', r.id, undefined);
    await expect(
      s.svc.adminPreview(r.id, { action: 'SPF_USE_HOSTED' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      s.svc.adminPreview('missing', { action: 'SPF_USE_HOSTED' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    const off = setup({ connected: false });
    const r2 = await off.svc.request('member', DOM, undefined);
    await expect(
      off.svc.adminPreview(r2.id, { action: 'SPF_USE_HOSTED' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('DnsFixProposalsService.adminApply (customer-authorised direct apply)', () => {
  const fix = { action: 'SPF_USE_HOSTED' as const };

  it('only an owner can authorise direct apply', async () => {
    const s = setup();
    await expect(
      s.svc.request('member', DOM, 'help', true),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      s.svc.request('admin', DOM, 'help', true),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const ok = await s.svc.request('owner', DOM, 'help', true);
    expect(ok.adminApplyAuthorized).toBe(true);
  });

  it('staff can never directly apply DMARC enforcement, even with customer consent', async () => {
    const s = setup();
    const r = await s.svc.request('owner', DOM, 'help', true);
    await expect(
      s.svc.adminApply(
        'staff',
        r.id,
        { action: 'DMARC_SET_POLICY', params: { policy: 'reject' } },
        changes,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(s.cloudflare.applyFor).not.toHaveBeenCalled();
  });

  it('stores consent only when the customer opts in; default is no authorisation', async () => {
    const s = setup();
    const r = await s.svc.request('member', DOM, 'help');
    expect(r.adminApplyAuthorized).toBe(false);
    expect(s.rows[0].admin_apply_authorized_at).toBeNull();
    const s2 = setup();
    const r2 = await s2.svc.request('owner', DOM, 'help', true);
    expect(r2.adminApplyAuthorized).toBe(true);
    expect(s2.rows[0]).toMatchObject({
      admin_apply_authorized_by_user_id: 'owner',
      admin_apply_consent_version: 'v1',
    });
    expect(s2.audits[0]).toMatchObject({
      action: 'dns_fix.requested',
      after: expect.objectContaining({ adminApplyAuthorized: true }),
    });
  });

  it('applies directly with the staff actor, updates the proposal, audits and notifies the workspace', async () => {
    const s = setup();
    const r = await s.svc.request('owner', DOM, 'help', true);
    const done = await s.svc.adminApply('staff', r.id, fix, changes);
    expect(done.status).toBe('APPLIED');
    expect(done.appliedByStaff).toBe(true);
    expect(s.rows[0]).toMatchObject({
      status: 'APPLIED',
      applied_by_user_id: 'staff',
      decided_by_user_id: 'staff',
    });
    expect(s.cloudflare.applyFor).toHaveBeenCalledWith(
      WS,
      DOM,
      expect.objectContaining({ action: 'SPF_USE_HOSTED' }),
      { userId: 'staff', proposalId: r.id, proposedBy: 'staff' },
      changes,
    );
    const applied = s.audits.find((a) => a.action === 'dns_fix.admin_applied');
    expect(applied).toMatchObject({ actor_user_id: 'staff', entity_id: r.id });
    expect(applied.after.changes).toEqual(changes);
    expect(s.alerts.map((a) => a.type)).toEqual([
      'DNS_FIX_APPLIED',
      'DNS_FIX_APPLIED',
    ]);
    expect(JSON.stringify([s.audits, s.alerts])).not.toMatch(
      /token|ciphertext/i,
    );
  });

  it('works on a PROPOSED request and records a pending verification', async () => {
    const s = setup({ pending: true });
    const r = await s.svc.request('owner', DOM, 'help', true);
    await s.svc.adminPropose('staff', r.id, fix);
    const done = await s.svc.adminApply('staff', r.id, fix, changes);
    expect(done.status).toBe('APPLIED');
    expect(done.resultNote).toMatch(/pending/i);
  });

  it('is refused (403) without customer authorisation and never touches Cloudflare', async () => {
    const s = setup();
    const r = await s.svc.request('member', DOM, 'help');
    await expect(
      s.svc.adminApply('staff', r.id, fix, changes),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(s.cloudflare.applyFor).not.toHaveBeenCalled();
    expect(s.rows[0].status).toBe('REQUESTED');
  });

  it.each(['APPLIED', 'CLOSED', 'REJECTED'] as const)(
    'is refused (409) when the request is already %s',
    async (status) => {
      const s = setup();
      const r = await s.svc.request('owner', DOM, 'help', true);
      s.rows[0].status = status;
      await expect(
        s.svc.adminApply('staff', r.id, fix, changes),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(s.cloudflare.applyFor).not.toHaveBeenCalled();
    },
  );

  it('cannot be applied twice (atomic claim)', async () => {
    const s = setup();
    const r = await s.svc.request('owner', DOM, 'help', true);
    await s.svc.adminApply('staff', r.id, fix, changes);
    await expect(
      s.svc.adminApply('staff', r.id, fix, changes),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(s.cloudflare.applyFor).toHaveBeenCalledTimes(1);
  });

  it('loses a concurrent claim with 409 and does not apply', async () => {
    const s = setup();
    const r = await s.svc.request('owner', DOM, 'help', true);
    // another staff member claims between the read and the claim
    const real = s.rows[0];
    jest
      .spyOn((s as any).svc['prisma'].dns_fix_proposals, 'updateMany')
      .mockResolvedValueOnce({ count: 0 }) // expireStale
      .mockResolvedValueOnce({ count: 0 }); // the claim
    await expect(
      s.svc.adminApply('staff', r.id, fix, changes),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(s.cloudflare.applyFor).not.toHaveBeenCalled();
    expect(real.status).toBe('REQUESTED');
  });

  it('requires a previewed diff, Cloudflare to be connected, and a known action', async () => {
    const s = setup();
    const r = await s.svc.request('owner', DOM, 'help', true);
    await expect(
      s.svc.adminApply('staff', r.id, fix, []),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    await expect(
      s.svc.adminApply('staff', r.id, { action: 'NOPE' as never }, changes),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    await expect(
      s.svc.adminApply('staff', 'missing', fix, changes),
    ).rejects.toBeInstanceOf(NotFoundException);
    const off = setup({ connected: false });
    const r2 = await off.svc.request('owner', DOM, 'help', true);
    await expect(
      off.svc.adminApply('staff', r2.id, fix, changes),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('a stale preview marks the request EXPIRED and a Cloudflare failure marks it FAILED, both audited', async () => {
    const s = setup();
    const r = await s.svc.request('owner', DOM, 'help', true);
    s.cloudflare.applyFor.mockRejectedValueOnce(new ConflictException('stale'));
    await expect(
      s.svc.adminApply('staff', r.id, fix, changes),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(s.rows[0].status).toBe('EXPIRED');
    const f = setup();
    const r2 = await f.svc.request('owner', DOM, 'help', true);
    f.cloudflare.applyFor.mockRejectedValueOnce(new Error('boom'));
    await expect(
      f.svc.adminApply('staff', r2.id, fix, changes),
    ).rejects.toThrow('boom');
    expect(f.rows[0].status).toBe('FAILED');
    expect(f.audits.map((a) => a.action)).toContain(
      'dns_fix.admin_apply_failed',
    );
  });
});

describe('DnsFixProposalsService.adminEnsureForServiceJob', () => {
  it('opens a REQUESTED proposal linked to the paid service job, or reuses an existing open one', async () => {
    const s = setup();
    (s as any).svc['prisma'].service_jobs = {
      findMany: jest.fn(async () => []),
      findUnique: jest.fn(async () => ({
        id: 'job-1',
        status: 'IN_PROGRESS',
        workspace_id: WS,
        domain_id: DOM,
        orders: { id: 'ord-1', status: 'PAID', user_id: 'owner' },
        domains: { id: DOM, verification_status: 'VERIFIED', deleted_at: null },
      })),
    };

    const created = await s.svc.adminEnsureForServiceJob('staff', 'job-1');
    expect(created.status).toBe('REQUESTED');
    expect(created.domain).toBe('example.com');
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0].service_job_id).toBe('job-1');
    expect(s.audits.map((a) => a.action)).toContain(
      'dns_fix.opened_for_service_job',
    );

    const reused = await s.svc.adminEnsureForServiceJob('staff', 'job-1');
    expect(reused.id).toBe(created.id);
    expect(s.rows).toHaveLength(1);
  });

  it('refuses closed or unpaid service jobs', async () => {
    const s = setup();
    (s as any).svc['prisma'].service_jobs = {
      findMany: jest.fn(async () => []),
      findUnique: jest.fn(async () => ({
        id: 'job-done',
        status: 'DONE',
        workspace_id: WS,
        domain_id: DOM,
        orders: { id: 'ord-1', status: 'PAID', user_id: 'owner' },
        domains: { id: DOM, verification_status: 'VERIFIED', deleted_at: null },
      })),
    };

    await expect(
      s.svc.adminEnsureForServiceJob('staff', 'job-done'),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('Done for You gate on staff-assisted DNS help', () => {
  it('refuses a request with 402 DONE_FOR_YOU_REQUIRED when no paid job covers the domain', async () => {
    const s = setup({ paidJob: false });
    const err = await s.svc.request('owner', DOM, 'help').catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(402);
    expect(err.getResponse()).toMatchObject({ code: 'DONE_FOR_YOU_REQUIRED' });
    expect(s.rows).toHaveLength(0);
  });

  it.each([
    ['CANCELED job', { status: 'CANCELED' }],
    ['DONE job', { status: 'DONE' }],
    ['REFUNDED order', { orders: { status: 'REFUNDED' } }],
    ['job for another domain', { domain_id: 'other-dom' }],
    ['job in another workspace', { workspace_id: 'other-ws' }],
  ])('does not unlock on a %s', async (_n, patch) => {
    const s = setup();
    Object.assign(s.job, patch);
    await expect(s.svc.request('owner', DOM, 'help')).rejects.toMatchObject({
      status: 402,
    });
  });

  it('keeps unlocking for a partially refunded order and links the job', async () => {
    const s = setup();
    s.job.orders.status = 'PARTIALLY_REFUNDED';
    await s.svc.request('member', DOM, 'help');
    expect(s.rows[0].service_job_id).toBe('job-1');
  });

  it('surfaces a lookup failure as an error, not as a payment refusal', async () => {
    const s = setup();
    (s as any).svc['prisma'].service_jobs.findFirst.mockRejectedValueOnce(
      new Error('db down'),
    );
    await expect(s.svc.request('owner', DOM, 'help')).rejects.toThrow(
      'db down',
    );
  });

  it('reports eligibility per domain', async () => {
    const yes = setup();
    await expect(yes.svc.helpEligibility('member', DOM)).resolves.toEqual({
      eligible: true,
      serviceJobId: 'job-1',
    });
    const no = setup({ paidJob: false });
    await expect(no.svc.helpEligibility('member', DOM)).resolves.toEqual({
      eligible: false,
      serviceJobId: null,
    });
    await expect(no.svc.helpEligibility('outsider', DOM)).rejects.toBeDefined();
  });

  it('blocks staff propose and apply on a legacy unlinked request, but not preview/close or customer reject', async () => {
    const s = setup();
    const r = await s.svc.request('owner', DOM, 'help', true);
    s.rows[0].service_job_id = null; // a request created before the gate existed
    const fix = { action: 'SPF_USE_HOSTED' as const };
    await expect(s.svc.adminPropose('staff', r.id, fix)).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(
      s.svc.adminApply('staff', r.id, fix, changes),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(s.cloudflare.applyFor).not.toHaveBeenCalled();
    await expect(s.svc.adminPreview(r.id, fix)).resolves.toBeDefined();
    const closed = await s.svc.adminClose('staff', r.id, 'unpaid');
    expect(closed.status).toBe('CLOSED');
  });

  it('blocks staff propose once the linked job is cancelled, yet the customer can still reject', async () => {
    const s = setup();
    const r = await s.svc.request('member', DOM, 'help');
    s.job.status = 'CANCELED';
    await expect(
      s.svc.adminPropose('staff', r.id, { action: 'SPF_USE_HOSTED' }),
    ).rejects.toBeInstanceOf(ConflictException);
    const rejected = await s.svc.reject('owner', WS, r.id);
    expect(rejected.status).toBe('REJECTED');
  });

  it('exposes billing context to staff and filters by link state', async () => {
    const s = setup();
    await s.svc.request('member', DOM, 'help');
    const list = await s.svc.adminList();
    expect(list.items[0]).toMatchObject({
      serviceJobId: 'job-1',
      jobStatus: 'IN_PROGRESS',
      orderStatus: 'PAID',
      billing: 'DFY',
    });
    expect(list.items[0].enforcement).toBeNull();
    s.job.status = 'CANCELED';
    expect((await s.svc.adminList()).items[0].billing).toBe('INACTIVE');
    s.rows[0].service_job_id = null;
    expect((await s.svc.adminList()).items[0].billing).toBe('UNLINKED');
  });
});
