/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any, @typescript-eslint/require-await */
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { fakeAccess } from '../../workspaces/testing/fake-access';
import { DnsFixProposalsService } from './dns-fix-proposals.service';

const WS = 'ws-1';
const DOM = 'dom-1';
const changes = [
  { op: 'update', type: 'TXT', name: 'example.com', after: 'v=spf1 ~all' },
];

function setup(
  opts: { connected?: boolean; blocked?: string; noop?: boolean } = {},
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
  const match = (r: any, where: any) =>
    Object.entries(where).every(([k, v]: [string, any]) => {
      if (v && typeof v === 'object' && 'lt' in v) return r[k] && r[k] < v.lt;
      if (v && typeof v === 'object' && 'in' in v) return v.in.includes(r[k]);
      return r[k] === v;
    });
  const prisma: any = {
    domains: {
      findFirst: jest.fn(async ({ where }: any) =>
        where.id === DOM && where.workspace_id === WS
          ? { id: DOM, verification_status: 'VERIFIED' }
          : null,
      ),
    },
    audit_logs: { create: jest.fn(async ({ data }: any) => audits.push(data)) },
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
          ...data,
        };
        rows.push(r);
        return decorate(r);
      }),
      findMany: jest.fn(async ({ where }: any) =>
        rows.filter((r) => match(r, where ?? {})).map(decorate),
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
    applyFor: jest.fn(async () => ({ applied: 1 })),
  };
  const notifications: any = {
    dispatchAlertNotifications: jest.fn(async () => undefined),
    dispatchWebhookNotifications: jest.fn(async () => undefined),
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
  const svc = new DnsFixProposalsService(
    prisma,
    access,
    cloudflare,
    notifications,
  );
  return { svc, rows, audits, alerts, cloudflare, notifications };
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
    const out = JSON.stringify(await s.svc.adminList());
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

  it('list is visible to viewers but not outsiders', async () => {
    const s = setup();
    await s.svc.request('member', DOM, undefined);
    expect(await s.svc.list('viewer', WS)).toHaveLength(1);
    await expect(s.svc.list('outsider', WS)).rejects.toBeDefined();
  });
});
