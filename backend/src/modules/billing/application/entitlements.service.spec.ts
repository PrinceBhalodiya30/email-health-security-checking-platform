/* eslint-disable @typescript-eslint/unbound-method -- jest mock doubles asserted by reference */
import {
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { EntitlementsService } from './entitlements.service';

const FREE_ROW = {
  id: 'plan-free',
  code: 'FREE',
  max_domains: 25,
  features: { manualScans: true },
};
const PROTECT_ROW = {
  id: 'plan-protect',
  code: 'PROTECT',
  max_domains: 25,
  features: {
    scheduledMonitoring: true,
    continuousDmarc: true,
    lookalikeMonitoring: true,
    alerts: true,
  },
};
const future = new Date(Date.now() + 10 * 86_400_000);

function build(opts: {
  subs?: Array<Record<string, unknown>>;
  domain?: unknown;
  protectedCount?: number;
  alreadyProtected?: unknown;
  domainCount?: number;
  role?: 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER' | null;
}) {
  const prisma = {
    plans: {
      findUnique: jest.fn().mockResolvedValue(FREE_ROW),
      findMany: jest.fn().mockResolvedValue([PROTECT_ROW]),
    },
    subscriptions: { findMany: jest.fn().mockResolvedValue(opts.subs ?? []) },
    domains: {
      count: jest.fn().mockResolvedValue(opts.domainCount ?? 0),
      findFirst: jest.fn().mockResolvedValue(opts.domain ?? null),
      findUnique: jest.fn().mockResolvedValue({ workspace_id: 'ws-1' }),
    },
    monitoring_domains: {
      count: jest.fn().mockResolvedValue(opts.protectedCount ?? 0),
      findFirst: jest.fn().mockResolvedValue(opts.alreadyProtected ?? null),
    },
  } as unknown as PrismaService;
  const access = {
    assertMembership: jest
      .fn()
      .mockImplementation(() =>
        opts.role === null
          ? Promise.reject(new NotFoundException())
          : Promise.resolve({ role: opts.role ?? 'OWNER' }),
      ),
    assertCanAdmin: jest.fn().mockImplementation((m: { role: string }) => {
      if (!['OWNER', 'ADMIN'].includes(m.role)) throw new ForbiddenException();
    }),
  } as unknown as WorkspaceAccessService;
  const config = {
    get: jest.fn((_k: string, d: unknown) => d),
  } as unknown as ConfigService;
  return {
    service: new EntitlementsService(prisma, access, config),
    prisma,
    access,
  };
}

const activeSub = (over: Record<string, unknown> = {}) => ({
  id: 'sub-1',
  workspace_id: 'ws-1',
  plan_id: 'plan-protect',
  status: 'ACTIVE',
  domain_count: 2,
  current_period_end: future,
  cancel_at_period_end: false,
  canceled_at: null,
  created_at: new Date(),
  ...over,
});

describe('EntitlementsService', () => {
  it('a workspace without a subscription is Free', async () => {
    const { service } = build({});
    const e = await service.getWorkspaceEntitlements('ws-1');
    expect(e.tier).toBe('FREE');
    expect((await service.canEnableMonitoring('ws-1')).code).toBe(
      'PROTECT_REQUIRED',
    );
    expect((await service.canProcessContinuousDmarc('ws-1')).allowed).toBe(
      false,
    );
    expect((await service.canEnableLookalikeMonitoring('ws-1')).allowed).toBe(
      false,
    );
    expect((await service.canSendAutomatedAlerts('ws-1')).allowed).toBe(false);
    expect(service.canRunManualScan().allowed).toBe(true);
  });

  it('an active Protect subscription allows every recurring capability', async () => {
    const { service } = build({ subs: [activeSub()] });
    expect((await service.canEnableMonitoring('ws-1')).allowed).toBe(true);
    expect((await service.canProcessContinuousDmarc('ws-1')).allowed).toBe(
      true,
    );
    expect((await service.canEnableLookalikeMonitoring('ws-1')).allowed).toBe(
      true,
    );
    expect((await service.canSendAutomatedAlerts('ws-1')).allowed).toBe(true);
  });

  it('continuous DMARC and alerts are per protected domain, not per workspace', async () => {
    const unprotected = build({ subs: [activeSub()] });
    const dmarc = await unprotected.service.canProcessContinuousDmarc(
      'ws-1',
      'dom-1',
    );
    expect(dmarc.allowed).toBe(false);
    expect(dmarc.code).toBe('PROTECT_REQUIRED');
    expect(
      (await unprotected.service.canSendAutomatedAlerts('ws-1', 'dom-1'))
        .allowed,
    ).toBe(false);
    expect(
      unprotected.prisma.monitoring_domains.findFirst,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { domain_id: 'dom-1', active: true, subscription_id: 'sub-1' },
      }),
    );

    const protectedDomain = build({
      subs: [activeSub()],
      alreadyProtected: { id: 'mon-1' },
    });
    expect(
      (await protectedDomain.service.canProcessContinuousDmarc('ws-1', 'dom-1'))
        .allowed,
    ).toBe(true);
  });

  it('past_due beyond grace reports PAYMENT_GRACE_EXPIRED; canceled falls back to Free', async () => {
    const old = new Date(Date.now() - 30 * 86_400_000);
    expect(
      (
        await build({
          subs: [activeSub({ status: 'PAST_DUE', current_period_end: old })],
        }).service.canEnableMonitoring('ws-1')
      ).code,
    ).toBe('PAYMENT_GRACE_EXPIRED');
    const canceled = build({
      subs: [activeSub({ status: 'CANCELED', canceled_at: old })],
    });
    const e = await canceled.service.getWorkspaceEntitlements('ws-1');
    expect(e.tier).toBe('FREE');
    expect(e.reportsAndHistory).toBe(true);
  });

  it('canAddDomain enforces the 25-domain limit from the plan row', async () => {
    expect(
      (await build({ domainCount: 24 }).service.canAddDomain('ws-1')).allowed,
    ).toBe(true);
    const full = await build({ domainCount: 25 }).service.canAddDomain('ws-1');
    expect(full).toMatchObject({
      allowed: false,
      code: 'DOMAIN_LIMIT_REACHED',
    });
    await expect(
      build({ domainCount: 25 }).service.assertCanAddDomain('ws-1'),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('canProtectDomain: domain must be verified and in THIS workspace; slots are limited', async () => {
    const eligible = { domain: { id: 'd1' }, subs: [activeSub()] };
    expect(
      await build({ ...eligible, protectedCount: 1 }).service.canProtectDomain(
        'ws-1',
        'd1',
      ),
    ).toMatchObject({
      allowed: true,
      subscriptionId: 'sub-1',
    });
    expect(
      (
        await build({
          subs: [activeSub()],
          domain: null,
        }).service.canProtectDomain('ws-1', 'd-other')
      ).code,
    ).toBe('DOMAIN_NOT_ELIGIBLE');
    expect(
      (
        await build({
          ...eligible,
          protectedCount: 2,
        }).service.canProtectDomain('ws-1', 'd1')
      ).code,
    ).toBe('NO_PROTECTED_CAPACITY');
    // idempotent for a domain that already holds a slot
    expect(
      (
        await build({
          ...eligible,
          protectedCount: 2,
          alreadyProtected: { id: 'm1' },
        }).service.canProtectDomain('ws-1', 'd1')
      ).allowed,
    ).toBe(true);
    // Free workspace
    expect(
      (
        await build({ domain: { id: 'd1' } }).service.canProtectDomain(
          'ws-1',
          'd1',
        )
      ).code,
    ).toBe('PROTECT_REQUIRED');
  });

  it('the domain lookup is scoped to the workspace (cross-workspace protection impossible)', async () => {
    const { service, prisma } = build({
      domain: { id: 'd1' },
      subs: [activeSub()],
    });
    await service.canProtectDomain('ws-1', 'd1');
    expect(prisma.domains.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspace_id: 'ws-1',
          id: 'd1',
        }) as unknown,
      }),
    );
  });

  it('assertAllowed answers 402 with a stable code', () => {
    const { service } = build({});
    try {
      service.assertAllowed({
        allowed: false,
        code: 'PROTECT_REQUIRED',
        reason: 'x',
      });
      fail('should throw');
    } catch (e) {
      expect((e as HttpException).getStatus()).toBe(402);
      expect((e as HttpException).getResponse()).toMatchObject({
        code: 'PROTECT_REQUIRED',
      });
    }
  });

  it('billing permission: non-members get 404 (no workspace enumeration)', async () => {
    await expect(
      build({ role: null }).service.assertWorkspaceBillingPermission(
        'u',
        'ws-1',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('billing permission: OWNER only; ADMIN may view; members cannot', async () => {
    await expect(
      build({ role: 'OWNER' }).service.assertWorkspaceBillingPermission(
        'u',
        'ws-1',
      ),
    ).resolves.toBeUndefined();
    await expect(
      build({ role: 'ADMIN' }).service.assertWorkspaceBillingPermission(
        'u',
        'ws-1',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      build({ role: 'MEMBER' }).service.assertWorkspaceBillingPermission(
        'u',
        'ws-1',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      build({ role: 'ADMIN' }).service.assertWorkspaceBillingView('u', 'ws-1'),
    ).resolves.toBeUndefined();
    await expect(
      build({ role: 'MEMBER' }).service.assertWorkspaceBillingView('u', 'ws-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('filterEntitledMonitors keeps only monitors on their own workspace live subscription', async () => {
    const { service } = build({ subs: [activeSub()] });
    const kept = await service.filterEntitledMonitors(
      [
        { id: 'a', workspace_id: 'ws-1', subscription_id: 'sub-1' },
        { id: 'legacy', workspace_id: 'ws-1', subscription_id: null },
        { id: 'other-sub', workspace_id: 'ws-1', subscription_id: 'sub-x' },
        { id: 'other-ws', workspace_id: 'ws-2', subscription_id: 'sub-1' },
      ],
      'scheduledMonitoring',
    );
    expect(kept.map((m) => m.id)).toEqual(['a']);
  });
});
