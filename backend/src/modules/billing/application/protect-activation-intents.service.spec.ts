/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- loose in-memory prisma fake */
import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  INTENT_TTL_MS,
  ProtectActivationIntentsService,
} from './protect-activation-intents.service';
import { ProtectActivationRegistry } from './protect-activation.registry';
import { ProtectCheckoutConfirmationService } from './protect-checkout-confirmation.service';
import { SubscriptionsService } from './subscriptions.service';

jest.mock('./stripe-subscription-sync', () => ({
  syncStripeSubscription: jest.fn().mockResolvedValue({ handled: true }),
}));
import { syncStripeSubscription } from './stripe-subscription-sync';

type Row = Record<string, any>;

/** Tiny where-matcher covering exactly what the service uses. */
function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    const v = row[key];
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('in' in cond) return (cond.in as unknown[]).includes(v);
      if ('lt' in cond) return v != null && v < cond.lt;
      if ('gte' in cond) return v != null && v >= cond.gte;
      if ('not' in cond) return v !== cond.not;
    }
    return v === cond;
  });
}

interface World {
  intents: Row[];
  sub: Row;
  domains: Row[];
  activeMonitors: Row[];
}

function build(
  over: {
    subStatus?: string;
    domainCount?: number;
    registered?: boolean;
    enable?: jest.Mock;
  } = {},
) {
  const world: World = {
    intents: [],
    sub: {
      id: 'sub-1',
      workspace_id: 'ws-1',
      status: over.subStatus ?? 'ACTIVE',
      domain_count: over.domainCount ?? 1,
      provider_subscription_id: 'ps_1',
      stripe_subscription_id: null,
    },
    domains: [
      { id: 'd1', name: 'one.example', workspace_id: 'ws-1', verified: true },
      { id: 'd2', name: 'two.example', workspace_id: 'ws-1', verified: true },
      { id: 'dx', name: 'raw.example', workspace_id: 'ws-1', verified: false },
      { id: 'dz', name: 'other.example', workspace_id: 'ws-2', verified: true },
    ],
    activeMonitors: [],
  };
  const withDomain = (r: Row) => ({
    ...r,
    domains: { name: world.domains.find((d) => d.id === r.domain_id)?.name },
  });
  let seq = 0;
  const prisma = {
    domains: {
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(
          world.domains.find(
            (d) =>
              d.id === where.id &&
              d.workspace_id === where.workspace_id &&
              d.verified,
          )
            ? { id: where.id }
            : null,
        ),
      ),
    },
    monitoring_domains: {
      findFirst: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(
          world.activeMonitors.find((m) => m.domain_id === where.domain_id) ??
            null,
        ),
      ),
    },
    subscriptions: {
      findUnique: jest.fn(() => Promise.resolve({ ...world.sub })),
    },
    audit_logs: { create: jest.fn().mockResolvedValue({}) },
    protect_activation_intents: {
      findFirst: jest.fn(({ where }: { where: Row }) => {
        const r = world.intents.find((i) => matches(i, where));
        return Promise.resolve(r ? withDomain(r) : null);
      }),
      findUnique: jest.fn(({ where }: { where: Row }) => {
        const r = world.intents.find((i) => i.id === where.id);
        return Promise.resolve(r ? withDomain(r) : null);
      }),
      create: jest.fn(({ data }: { data: Row }) => {
        const open = ['AWAITING_PAYMENT', 'ACTIVATING', 'ACTIVATION_FAILED'];
        if (
          world.intents.some(
            (i) =>
              i.workspace_id === data.workspace_id && open.includes(i.status),
          )
        ) {
          return Promise.reject(
            new Prisma.PrismaClientKnownRequestError('unique', {
              code: 'P2002',
              clientVersion: 'x',
            }),
          );
        }
        const row = {
          attempts: 0,
          retryable: false,
          lease_until: null,
          activated_at: null,
          failure_code: null,
          created_at: new Date(Date.now() + seq++),
          ...data,
        };
        world.intents.push(row);
        return Promise.resolve(row);
      }),
      // Atomic by construction (single synchronous section), like one SQL UPDATE.
      updateMany: jest.fn(({ where, data }: { where: Row; data: Row }) => {
        const hit = world.intents.filter((i) => matches(i, where));
        for (const row of hit) {
          for (const [k, v] of Object.entries(data)) {
            row[k] =
              v && typeof v === 'object' && 'increment' in v
                ? row[k] + v.increment
                : v;
          }
        }
        return Promise.resolve({ count: hit.length });
      }),
    },
  } as unknown as PrismaService;
  const registry = new ProtectActivationRegistry();
  const enable = over.enable ?? jest.fn().mockResolvedValue({});
  if (over.registered !== false)
    registry.register({ enableProtection: enable });
  const service = new ProtectActivationIntentsService(prisma, registry);
  return { service, world, enable, prisma };
}

async function seedAwaiting(
  t: ReturnType<typeof build>,
  domainId = 'd2',
  target = 2,
) {
  const plan = await t.service.planAwaitingPayment('ws-1', 'sub-1', domainId);
  if (!plan) throw new Error('expected a plan');
  await t.service.saveAwaitingPayment({
    plan,
    workspaceId: 'ws-1',
    subscriptionId: 'sub-1',
    userId: 'owner-1',
    baseQuantity: target - 1,
    targetQuantity: target,
  });
  return plan.intentId;
}

const httpError = (status: number, code?: string) =>
  new HttpException({ statusCode: status, code, message: 'nope' }, status);

describe('ProtectActivationIntentsService: creating the intent', () => {
  it('stores the selected domain server-side as AWAITING_PAYMENT with an expiry', async () => {
    const t = build();
    const id = await seedAwaiting(t);
    expect(t.world.intents).toHaveLength(1);
    expect(t.world.intents[0]).toMatchObject({
      id,
      domain_id: 'd2',
      status: 'AWAITING_PAYMENT',
      requested_by_user_id: 'owner-1',
      base_quantity: 1,
      target_quantity: 2,
    });
    const ttl = t.world.intents[0].expires_at.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(INTENT_TTL_MS - 5_000);
    expect(t.enable).not.toHaveBeenCalled();
  });

  it('rejects an unverified, foreign-workspace or unknown domain before any payment link exists', async () => {
    const t = build();
    for (const id of ['dx', 'dz', 'nope']) {
      await expect(
        t.service.planAwaitingPayment('ws-1', 'sub-1', id),
      ).rejects.toBeInstanceOf(ConflictException);
    }
    expect(t.world.intents).toHaveLength(0);
  });

  it('does nothing for a domain that is already protected', async () => {
    const t = build();
    t.world.activeMonitors.push({ domain_id: 'd2' });
    await expect(
      t.service.planAwaitingPayment('ws-1', 'sub-1', 'd2'),
    ).resolves.toBeNull();
  });

  it('re-targets the same unpaid intent when another domain is picked (one open intent per workspace)', async () => {
    const t = build();
    const first = await seedAwaiting(t, 'd2');
    const second = await seedAwaiting(t, 'd1');
    expect(second).toBe(first);
    expect(t.world.intents).toHaveLength(1);
    expect(t.world.intents[0].domain_id).toBe('d1');
  });

  it('a new explicit request supersedes a failed paid intent, but not one being activated right now', async () => {
    const t = build({ domainCount: 2 });
    const id = await seedAwaiting(t);
    t.enable.mockRejectedValueOnce(httpError(404));
    await t.service.fulfilForSubscription('sub-1');
    expect(t.world.intents[0].id).toBe(id);
    expect(t.world.intents[0].status).toBe('ACTIVATION_FAILED');
    const plan = await t.service.planAwaitingPayment('ws-1', 'sub-1', 'd1');
    expect(plan?.existing).toBe(false);
    expect(plan?.intentId).not.toBe(id);
    expect(t.world.intents[0]).toMatchObject({
      status: 'CANCELED',
      failure_code: 'SUPERSEDED',
    });
    t.world.intents.push({
      id: 'busy',
      workspace_id: 'ws-1',
      status: 'ACTIVATING',
    });
    await expect(
      t.service.planAwaitingPayment('ws-1', 'sub-1', 'd1'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('turns a unique-index race into a clean conflict', async () => {
    const t = build();
    await seedAwaiting(t);
    // Simulate a racing creator that planned "new" before the winner committed.
    await expect(
      t.service.saveAwaitingPayment({
        plan: { intentId: 'other-id', domainId: 'd1', existing: false },
        workspaceId: 'ws-1',
        subscriptionId: 'sub-1',
        userId: 'owner-1',
        baseQuantity: 1,
        targetQuantity: 2,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('ProtectActivationIntentsService: activation only after confirmed payment', () => {
  it('does not activate while the provider-confirmed quantity has not reached the target', async () => {
    const t = build({ domainCount: 1 });
    await seedAwaiting(t, 'd2', 2);
    await t.service.fulfilForSubscription('sub-1');
    expect(t.enable).not.toHaveBeenCalled();
    expect(t.world.intents[0].status).toBe('AWAITING_PAYMENT');
  });

  it('does not activate while the subscription is not currently entitled (PAST_DUE)', async () => {
    const t = build({ domainCount: 2, subStatus: 'PAST_DUE' });
    await seedAwaiting(t);
    await t.service.fulfilForSubscription('sub-1');
    expect(t.enable).not.toHaveBeenCalled();
  });

  it('activates exactly the selected domain, as the requester, once paid', async () => {
    const t = build({ domainCount: 2 });
    await seedAwaiting(t, 'd2', 2);
    const view = await t.service.fulfilForSubscription('sub-1');
    expect(t.enable).toHaveBeenCalledTimes(1);
    expect(t.enable).toHaveBeenCalledWith('d2', 'owner-1');
    expect(view).toMatchObject({
      status: 'ACTIVATED',
      paid: true,
      domainName: 'two.example',
    });
    expect(t.world.intents[0].activated_at).toBeInstanceOf(Date);
  });

  it('duplicate webhook delivery (sequential) activates once', async () => {
    const t = build({ domainCount: 2 });
    await seedAwaiting(t);
    await t.service.fulfilForSubscription('sub-1');
    await t.service.fulfilForSubscription('sub-1');
    await t.service.fulfilForSubscription('sub-1');
    expect(t.enable).toHaveBeenCalledTimes(1);
  });

  it('webhook and browser return racing each other activate once', async () => {
    const t = build({ domainCount: 2 });
    await seedAwaiting(t);
    let release!: () => void;
    t.enable.mockImplementation(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const webhook = t.service.fulfilForSubscription('sub-1');
    const browserReturn = t.service.fulfilForSubscription('sub-1');
    const retry = t.service.fulfilForSubscription('sub-1', {
      force: true,
      actorUserId: 'owner-1',
    });
    await new Promise((r) => setTimeout(r, 20)); // let all three reach the claim
    release();
    await Promise.all([webhook, browserReturn, retry]);
    expect(t.enable).toHaveBeenCalledTimes(1);
    expect(t.world.intents[0].status).toBe('ACTIVATED');
  });

  it('does not activate in a process where monitoring is not registered (worker) and keeps the intent', async () => {
    const t = build({ domainCount: 2, registered: false });
    await seedAwaiting(t);
    const view = await t.service.fulfilForSubscription('sub-1');
    expect(view?.status).toBe('AWAITING_PAYMENT');
    expect(view?.paid).toBe(true);
  });

  it('cancels the intent when the subscription has ended, without activating', async () => {
    const t = build({ domainCount: 2, subStatus: 'CANCELED' });
    await seedAwaiting(t);
    await t.service.fulfilForSubscription('sub-1');
    expect(t.enable).not.toHaveBeenCalled();
    expect(t.world.intents[0]).toMatchObject({
      status: 'CANCELED',
      failure_code: 'SUBSCRIPTION_ENDED',
    });
  });

  it('reclaims a crashed ACTIVATING claim once its lease has expired, not before', async () => {
    const t = build({ domainCount: 2 });
    await seedAwaiting(t);
    Object.assign(t.world.intents[0], {
      status: 'ACTIVATING',
      lease_until: new Date(Date.now() + 60_000),
    });
    await t.service.fulfilForSubscription('sub-1');
    expect(t.enable).not.toHaveBeenCalled();
    t.world.intents[0].lease_until = new Date(Date.now() - 1);
    await t.service.fulfilForSubscription('sub-1');
    expect(t.enable).toHaveBeenCalledTimes(1);
  });
});

describe('ProtectActivationIntentsService: failures keep the user intent', () => {
  it.each([
    [
      'domain no longer eligible',
      httpError(402, 'DOMAIN_NOT_ELIGIBLE'),
      'DOMAIN_NOT_ELIGIBLE',
    ],
    [
      'another domain took the slot',
      httpError(402, 'NO_PROTECTED_CAPACITY'),
      'NO_PROTECTED_CAPACITY',
    ],
    ['requester lost access', new ForbiddenException('x'), 'NOT_ALLOWED'],
    ['domain deleted', new NotFoundException('x'), 'DOMAIN_NOT_FOUND'],
  ])(
    '%s: permanent failure, paid slot kept, no automatic retry',
    async (_n, err, code) => {
      const t = build({ domainCount: 2 });
      await seedAwaiting(t);
      t.enable.mockRejectedValueOnce(err);
      const view = await t.service.fulfilForSubscription('sub-1');
      expect(view).toMatchObject({
        status: 'ACTIVATION_FAILED',
        failureCode: code,
        retryable: false,
        paid: true,
      });
      await t.service.fulfilForSubscription('sub-1'); // later webhook: not retried
      expect(t.enable).toHaveBeenCalledTimes(1);
    },
  );

  it('never leaks the raw error message into the stored failure', async () => {
    const t = build({ domainCount: 2 });
    await seedAwaiting(t);
    t.enable.mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.5'));
    await t.service.fulfilForSubscription('sub-1');
    expect(JSON.stringify(t.world.intents[0])).not.toContain('ECONNREFUSED');
    expect(t.world.intents[0].failure_code).toBe('ACTIVATION_ERROR');
  });

  it('transient failure is retried by the next sync automatically', async () => {
    const t = build({ domainCount: 2 });
    await seedAwaiting(t);
    t.enable.mockRejectedValueOnce(new Error('db blip'));
    await t.service.fulfilForSubscription('sub-1');
    expect(t.world.intents[0]).toMatchObject({
      status: 'ACTIVATION_FAILED',
      retryable: true,
    });
    await t.service.fulfilForSubscription('sub-1');
    expect(t.enable).toHaveBeenCalledTimes(2);
    expect(t.world.intents[0].status).toBe('ACTIVATED');
  });

  it('manual retry re-runs a permanent failure, as the retrying owner, and is a no-op once activated', async () => {
    const t = build({ domainCount: 2 });
    await seedAwaiting(t);
    t.enable.mockRejectedValueOnce(new ForbiddenException('x'));
    await t.service.fulfilForSubscription('sub-1');
    const view = await t.service.fulfilForSubscription('sub-1', {
      force: true,
      actorUserId: 'owner-2',
    });
    expect(t.enable).toHaveBeenLastCalledWith('d2', 'owner-2');
    expect(view?.status).toBe('ACTIVATED');
    await t.service.fulfilForSubscription('sub-1', { force: true });
    expect(t.enable).toHaveBeenCalledTimes(2);
  });

  it('retarget switches a failed intent to another verified domain and rejects an ineligible one', async () => {
    const t = build({ domainCount: 2 });
    const id = await seedAwaiting(t, 'd2');
    t.enable.mockRejectedValueOnce(httpError(402, 'DOMAIN_NOT_ELIGIBLE'));
    await t.service.fulfilForSubscription('sub-1');
    await expect(t.service.retarget('ws-1', id, 'dx')).rejects.toBeInstanceOf(
      ConflictException,
    );
    await t.service.retarget('ws-1', id, 'd1');
    await t.service.fulfilForSubscription('sub-1', { force: true });
    expect(t.enable).toHaveBeenLastCalledWith('d1', 'owner-1');
  });
});

describe('ProtectActivationIntentsService: abandoned and stale intents', () => {
  it('an abandoned unpaid intent expires, grants nothing and frees the workspace', async () => {
    const t = build({ domainCount: 1 });
    await seedAwaiting(t);
    t.world.intents[0].expires_at = new Date(Date.now() - 1000);
    await expect(t.service.getCurrent('ws-1')).resolves.toBeNull();
    expect(t.world.intents[0].status).toBe('EXPIRED');
    expect(t.enable).not.toHaveBeenCalled();
    // The workspace can start a new request.
    await expect(seedAwaiting(t, 'd1')).resolves.toBeTruthy();
  });

  it('a PAID intent is never expired, even past its expiry (money was taken)', async () => {
    const t = build({ domainCount: 2 });
    await seedAwaiting(t);
    t.world.intents[0].expires_at = new Date(Date.now() - 1000);
    const view = await t.service.fulfilForSubscription('sub-1');
    expect(view?.status).toBe('ACTIVATED');
  });

  it('reports payment pending vs payment received in the view', async () => {
    const t = build({ domainCount: 1 });
    await seedAwaiting(t);
    expect((await t.service.getCurrent('ws-1'))?.paid).toBe(false);
    t.world.sub.domain_count = 2;
    expect((await t.service.getCurrent('ws-1'))?.paid).toBe(true);
  });

  it('requireIntent is workspace-scoped (another workspace gets 404)', async () => {
    const t = build();
    const id = await seedAwaiting(t);
    await expect(
      t.service.requireIntent('ws-OTHER', id),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('ProtectCheckoutConfirmationService intent return/retry', () => {
  function wire(role: 'OWNER' | 'ADMIN' = 'OWNER', domainCount = 2) {
    const t = build({ domainCount });
    const subs = {
      providerSubscriptionIdOf: jest.fn().mockResolvedValue('ps_1'),
      fulfilActivationIntents: jest.fn((id: string, o: object) =>
        t.service.fulfilForSubscription(id, o),
      ),
    } as unknown as SubscriptionsService;
    const service = new ProtectCheckoutConfirmationService(
      {
        assertWorkspaceBillingPermission: jest.fn(() =>
          role === 'OWNER'
            ? Promise.resolve()
            : Promise.reject(new ForbiddenException('owner only')),
        ),
      } as never,
      subs,
      {} as never,
      t.service,
    );
    return { t, service };
  }

  beforeEach(() => {
    (syncStripeSubscription as jest.Mock).mockReset();
  });

  it('browser return re-reads Stripe, and a webhook sync that already activated makes it a no-op', async () => {
    const { t, service } = wire();
    const id = await seedAwaiting(t);
    (syncStripeSubscription as jest.Mock).mockImplementation(() =>
      t.service.fulfilForSubscription('sub-1').then(() => ({ handled: true })),
    );
    const first = await service.confirmActivationIntent('u', 'ws-1', id);
    const second = await service.confirmActivationIntent('u', 'ws-1', id);
    expect(first.intent.status).toBe('ACTIVATED');
    expect(second.intent.status).toBe('ACTIVATED');
    expect(t.enable).toHaveBeenCalledTimes(1);
  });

  it('browser return before payment is confirmed activates nothing', async () => {
    const { t, service } = wire('OWNER', 1);
    const id = await seedAwaiting(t);
    (syncStripeSubscription as jest.Mock).mockResolvedValue({ handled: true });
    const res = await service.confirmActivationIntent('u', 'ws-1', id);
    expect(res.intent).toMatchObject({
      status: 'AWAITING_PAYMENT',
      paid: false,
    });
    expect(t.enable).not.toHaveBeenCalled();
  });

  it('only the OWNER can confirm or retry, and another workspace cannot see the intent', async () => {
    const { t, service } = wire('ADMIN');
    const id = await seedAwaiting(t);
    await expect(
      service.confirmActivationIntent('u', 'ws-1', id),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.retryActivationIntent('u', 'ws-1', id),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const owner = wire('OWNER');
    const id2 = await seedAwaiting(owner.t);
    await expect(
      owner.service.confirmActivationIntent('u', 'ws-OTHER', id2),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(t.enable).not.toHaveBeenCalled();
  });

  it('retry after a failed activation does not touch the subscription quantity and ignores a browser domain that is not eligible', async () => {
    const { t, service } = wire();
    const id = await seedAwaiting(t, 'd2');
    t.enable.mockRejectedValueOnce(httpError(402, 'NO_PROTECTED_CAPACITY'));
    (syncStripeSubscription as jest.Mock).mockResolvedValue({ handled: true });
    await t.service.fulfilForSubscription('sub-1');
    await expect(
      service.retryActivationIntent('owner-9', 'ws-1', id, 'dz'),
    ).rejects.toBeInstanceOf(ConflictException);
    const ok = await service.retryActivationIntent('owner-9', 'ws-1', id);
    expect(ok.intent.status).toBe('ACTIVATED');
    expect(t.enable).toHaveBeenLastCalledWith('d2', 'owner-9');
  });

  it('retry on an ended request is a conflict and on an activated one a no-op', async () => {
    const { t, service } = wire();
    const id = await seedAwaiting(t);
    (syncStripeSubscription as jest.Mock).mockResolvedValue({ handled: true });
    await t.service.fulfilForSubscription('sub-1');
    const again = await service.retryActivationIntent('u', 'ws-1', id);
    expect(again.intent.status).toBe('ACTIVATED');
    expect(t.enable).toHaveBeenCalledTimes(1);
    t.world.intents[0].status = 'EXPIRED';
    await expect(
      service.retryActivationIntent('u', 'ws-1', id),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('SubscriptionsService.changeQuantity binds the selected domain to the payment', () => {
  function wire(
    outcome:
      | { status: 'APPLIED' }
      | { status: 'REQUIRES_PAYMENT'; paymentUrl: string },
  ) {
    const t = build({ domainCount: 1 });
    const sub = {
      id: 'sub-1',
      domain_count: 1,
      provider_subscription_id: 'ps_1',
      stripe_subscription_id: null,
    };
    const prisma = {
      subscriptions: {
        findFirst: jest.fn().mockResolvedValue(sub),
        update: jest.fn().mockResolvedValue({}),
        findUnique: jest.fn(),
      },
      monitoring_domains: { count: jest.fn().mockResolvedValue(1) },
      domains: { count: jest.fn().mockResolvedValue(5) },
      audit_logs: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn((fn: (tx: unknown) => unknown) =>
        fn({ $executeRaw: jest.fn() }),
      ),
    } as unknown as PrismaService;
    const provider = {
      updateSubscriptionQuantity: jest.fn().mockResolvedValue(outcome),
    };
    const entitlements = {
      assertWorkspaceBillingPermission: jest.fn().mockResolvedValue(undefined),
      getWorkspaceEntitlements: jest
        .fn()
        .mockResolvedValue({ tier: 'PROTECT', maxSavedDomains: 25 }),
    };
    const service = new SubscriptionsService(
      prisma,
      {} as never,
      entitlements as never,
      {} as never,
      provider as never,
      new ProtectActivationRegistry(),
      t.service,
    );
    return { t, service, provider };
  }

  it('REQUIRES_PAYMENT stores the intent, passes its id to the provider, and activates nothing', async () => {
    const { t, service, provider } = wire({
      status: 'REQUIRES_PAYMENT',
      paymentUrl: 'https://billing.stripe.com/p/session/x',
    });
    const res = (await service.changeQuantity('owner-1', 'ws-1', 2, 'd2')) as {
      quantityChange: { status: string; intentId?: string };
    };
    expect(t.world.intents).toHaveLength(1);
    expect(t.world.intents[0]).toMatchObject({
      domain_id: 'd2',
      status: 'AWAITING_PAYMENT',
      target_quantity: 2,
    });
    expect(res.quantityChange.intentId).toBe(t.world.intents[0].id);
    expect(provider.updateSubscriptionQuantity).toHaveBeenCalledWith(
      expect.objectContaining({ intentId: t.world.intents[0].id }),
    );
    expect(t.enable).not.toHaveBeenCalled();
  });

  it('rejects an ineligible domain before the provider is called', async () => {
    const { service, provider } = wire({
      status: 'REQUIRES_PAYMENT',
      paymentUrl: 'https://billing.stripe.com/p/session/x',
    });
    await expect(
      service.changeQuantity('owner-1', 'ws-1', 2, 'dx'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(provider.updateSubscriptionQuantity).not.toHaveBeenCalled();
  });

  it('without a domain (billing page quantity box) behaves exactly as before: no intent', async () => {
    const { t, service } = wire({
      status: 'REQUIRES_PAYMENT',
      paymentUrl: 'https://billing.stripe.com/p/session/x',
    });
    await service.changeQuantity('owner-1', 'ws-1', 2);
    expect(t.world.intents).toHaveLength(0);
  });

  it('an immediately applied change creates no intent (the caller enables the domain itself)', async () => {
    const { t, service } = wire({ status: 'APPLIED' });
    await service.changeQuantity('owner-1', 'ws-1', 2, 'd2');
    expect(t.world.intents).toHaveLength(0);
  });
});

describe('http status sanity', () => {
  it('uses 402 for entitlement failures', () => {
    expect(HttpStatus.PAYMENT_REQUIRED).toBe(402);
  });
});
