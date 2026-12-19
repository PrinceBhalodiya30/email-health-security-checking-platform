/* eslint-disable @typescript-eslint/unbound-method -- jest mock doubles asserted by reference */
import {
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { UnconfiguredPaymentProvider } from '../infrastructure/unconfigured-payment.provider';
import { EntitlementsService } from './entitlements.service';
import { BillingCustomerService } from './billing-customer.service';
import { PaymentProviderPort } from './payment-provider.port';
import { SubscriptionsService } from './subscriptions.service';

function build(
  over: {
    verifiedDomainIds?: string[];
    chosenAtCheckout?: string[];
    role?: 'OWNER' | 'ADMIN' | 'MEMBER';
    tier?: 'FREE' | 'PROTECT';
    eligible?: number;
    protectedNow?: number;
    existingByProvider?: Record<string, unknown> | null;
    provider?: PaymentProviderPort;
    customerId?: string | null;
    paymentRows?: Array<Record<string, unknown>>;
  } = {},
) {
  const role = over.role ?? 'OWNER';
  const sub = {
    id: 'sub-1',
    workspace_id: 'ws-1',
    domain_count: 3,
    provider_subscription_id: 'ps_1',
    stripe_subscription_id: null,
  };
  const tx = {
    subscriptions: {
      findFirst: jest.fn().mockResolvedValue(over.existingByProvider ?? null),
      update: jest
        .fn()
        .mockImplementation(({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: 'sub-1', ...data }),
        ),
      create: jest
        .fn()
        .mockImplementation(({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: 'sub-new', ...data }),
        ),
    },
  };
  const prisma = {
    products: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: 'prod-1', plan_id: 'plan-protect' }),
    },
    subscriptions: {
      findFirst: jest.fn().mockResolvedValue(sub),
      update: jest.fn().mockResolvedValue({}),
    },
    domains: {
      count: jest.fn().mockResolvedValue(over.eligible ?? 5),
      findMany: jest
        .fn()
        .mockResolvedValue(
          (over.verifiedDomainIds ?? []).map((id) => ({ id })),
        ),
    },
    monitoring_domains: {
      count: jest.fn().mockResolvedValue(over.protectedNow ?? 1),
    },
    audit_logs: { create: jest.fn().mockResolvedValue({}) },
    payments: {
      findMany: jest.fn().mockResolvedValue(over.paymentRows ?? []),
    },
    $transaction: jest
      .fn()
      .mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  const access = {
    assertMembership: jest.fn().mockResolvedValue({ role }),
    assertCanView: jest.fn(),
  } as unknown as WorkspaceAccessService;
  const entitlements = {
    assertWorkspaceBillingPermission: jest
      .fn()
      .mockImplementation(() =>
        role === 'OWNER'
          ? Promise.resolve()
          : Promise.reject(
              new ForbiddenException(
                'Only the workspace owner can manage billing.',
              ),
            ),
      ),
    assertWorkspaceBillingView: jest.fn(),
    getWorkspaceEntitlements: jest.fn().mockResolvedValue({
      tier: over.tier ?? 'PROTECT',
      maxSavedDomains: 25,
      subscription: over.tier === 'FREE' ? null : { id: 'sub-1' },
    }),
  } as unknown as EntitlementsService;
  const provider: PaymentProviderPort = over.provider ?? {
    code: 'TESTPAY',
    createCustomer: jest.fn().mockResolvedValue({ customerId: 'cus_1' }),
    createSubscriptionCheckout: jest
      .fn()
      .mockResolvedValue({ checkoutUrl: 'https://pay.example.test/c/1' }),
    updateSubscriptionQuantity: jest
      .fn()
      .mockResolvedValue({ status: 'APPLIED' }),
    cancelSubscriptionAtPeriodEnd: jest.fn().mockResolvedValue(undefined),
    createOneTimeCheckout: jest.fn(),
    expireCheckoutSession: jest.fn(),
    reactivateSubscription: jest.fn().mockResolvedValue(undefined),
    cancelSubscriptionImmediately: jest.fn().mockResolvedValue(undefined),
    createPortalSession: jest
      .fn()
      .mockResolvedValue({ url: 'https://portal.example.test/s/1' }),
    listInvoices: jest.fn().mockResolvedValue([]),
    getSelectedDomainIds: jest
      .fn()
      .mockResolvedValue(over.chosenAtCheckout ?? []),
  };
  return {
    service: new SubscriptionsService(
      prisma,
      access,
      entitlements,
      {
        getOrCreate: jest.fn().mockResolvedValue('cus_1'),
        findExisting: jest
          .fn()
          .mockResolvedValue(
            over.customerId === undefined ? 'cus_1' : over.customerId,
          ),
      } as unknown as BillingCustomerService,
      provider,
    ),
    prisma,
    tx,
    provider,
    entitlements,
  };
}

describe('SubscriptionsService (step 2: lifecycle, portal, history)', () => {
  it('reactivate, cancel-now and portal are OWNER-only and never reach the provider otherwise', async () => {
    for (const role of ['ADMIN', 'MEMBER'] as const) {
      const { service, provider } = build({ role });
      await expect(service.reactivate('u', 'ws-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(
        service.cancelImmediately('u', 'ws-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.createPortalSession('u', 'ws-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(provider.reactivateSubscription).not.toHaveBeenCalled();
      expect(provider.cancelSubscriptionImmediately).not.toHaveBeenCalled();
      expect(provider.createPortalSession).not.toHaveBeenCalled();
    }
  });

  it('reactivate only works while a cancellation is pending', async () => {
    const { service, provider, prisma } = build();
    (prisma.subscriptions.findFirst as jest.Mock).mockResolvedValue({
      id: 'sub-1',
      provider_subscription_id: 'ps_1',
      stripe_subscription_id: null,
      cancel_at_period_end: false,
    });
    await expect(service.reactivate('u', 'ws-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    (prisma.subscriptions.findFirst as jest.Mock).mockResolvedValue({
      id: 'sub-1',
      provider_subscription_id: 'ps_1',
      stripe_subscription_id: null,
      cancel_at_period_end: true,
    });
    await service.reactivate('u', 'ws-1');
    expect(provider.reactivateSubscription).toHaveBeenCalledWith({
      providerSubscriptionId: 'ps_1',
    });
    expect(prisma.subscriptions.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: { cancel_at_period_end: false },
    });
  });

  it('cancel-now ends the subscription at the provider then locally, keeping history', async () => {
    const { service, provider, prisma } = build();
    await service.cancelImmediately('u', 'ws-1');
    expect(provider.cancelSubscriptionImmediately).toHaveBeenCalledWith({
      providerSubscriptionId: 'ps_1',
    });
    const calls = (prisma.subscriptions.update as jest.Mock).mock
      .calls as Array<[{ data: Record<string, unknown> }]>;
    const call = calls[0][0];
    expect(call.data.status).toBe('CANCELED');
    expect(call.data.canceled_at).toBeInstanceOf(Date);
  });

  it('portal needs an existing billing account', async () => {
    await expect(
      build({ customerId: null }).service.createPortalSession('u', 'ws-1'),
    ).rejects.toBeInstanceOf(ConflictException);
    const { service, provider } = build();
    await expect(service.createPortalSession('u', 'ws-1')).resolves.toEqual({
      url: 'https://portal.example.test/s/1',
    });
    expect(provider.createPortalSession).toHaveBeenCalledWith({
      customerId: 'cus_1',
      workspaceId: 'ws-1',
    });
  });

  it('payment history is scoped to the workspace, paginated and labels refunds', async () => {
    const rows = ['a', 'b', 'c'].map((id, i) => ({
      id,
      amount_minor: 900,
      currency: 'GBP',
      status: i === 1 ? 'REFUNDED' : 'SUCCEEDED',
      method: i === 1 ? 'refund' : null,
      receipt_url: null,
      created_at: new Date(2026, 0, 3 - i),
      subscription_id: 'sub-1',
      order_id: null,
      orders: null,
    }));
    const { service, prisma } = build({ paymentRows: rows });
    const page = await service.listPayments('u', 'ws-1', 2);
    expect(page.items.map((i) => i.id)).toEqual(['a', 'b']);
    expect(page.items[1].kind).toBe('REFUND');
    expect(page.nextCursor).toBe('b');
    const calls = (prisma.payments.findMany as jest.Mock).mock.calls as Array<
      [{ where: unknown }]
    >;
    expect(JSON.stringify(calls[0][0].where)).toContain('ws-1');
  });

  it('invoices are empty without a billing account and come from the provider otherwise', async () => {
    await expect(
      build({ customerId: null }).service.listInvoices('u', 'ws-1'),
    ).resolves.toEqual([]);
    const { service, provider } = build();
    await service.listInvoices('u', 'ws-1');
    expect(provider.listInvoices).toHaveBeenCalledWith({
      customerId: 'cus_1',
      limit: 24,
    });
  });
});

describe('SubscriptionsService', () => {
  it('billing mutations are OWNER-only; ADMIN and members are refused before any provider call', async () => {
    for (const role of ['ADMIN', 'MEMBER'] as const) {
      const { service, provider } = build({ role, tier: 'FREE' });
      await expect(
        service.startCheckout('u', 'ws-1', 2),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.changeQuantity('u', 'ws-1', 2),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        service.cancelAtPeriodEnd('u', 'ws-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(provider.createSubscriptionCheckout).not.toHaveBeenCalled();
      expect(provider.updateSubscriptionQuantity).not.toHaveBeenCalled();
    }
  });

  it('with no payment provider approved, checkout fails closed with 503 (never a fake success)', async () => {
    const { service } = build({
      tier: 'FREE',
      provider: new UnconfiguredPaymentProvider(),
    });
    await expect(service.startCheckout('u', 'ws-1', 2)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('checkout: quantity may not exceed verified domains, the 25-domain cap or the single-subscription rule', async () => {
    await expect(
      build({ tier: 'FREE', eligible: 5 }).service.startCheckout(
        'u',
        'ws-1',
        3,
      ),
    ).resolves.toEqual({
      checkoutUrl: 'https://pay.example.test/c/1',
    });
    const tooMany = build({ tier: 'FREE', eligible: 1 });
    await expect(
      tooMany.service.startCheckout('u', 'ws-1', 3),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tooMany.provider.createSubscriptionCheckout).not.toHaveBeenCalled();
    await expect(
      build({ tier: 'FREE', eligible: 0 }).service.startCheckout(
        'u',
        'ws-1',
        26,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      build({ tier: 'PROTECT' }).service.startCheckout('u', 'ws-1', 1),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('checkout with chosen domains: passes verified workspace domains to the provider', async () => {
    const t = build({ tier: 'FREE', verifiedDomainIds: ['d1', 'd2'] });
    await t.service.startCheckout('u', 'ws-1', 2, ['d1', 'd2']);
    expect(t.provider.createSubscriptionCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ quantity: 2, domainIds: ['d1', 'd2'] }),
    );
  });

  it('checkout with chosen domains: rejects a count mismatch or any unverified / foreign domain', async () => {
    const mismatch = build({ tier: 'FREE', verifiedDomainIds: ['d1', 'd2'] });
    await expect(
      mismatch.service.startCheckout('u', 'ws-1', 3, ['d1', 'd2']),
    ).rejects.toBeInstanceOf(ConflictException);
    const foreign = build({ tier: 'FREE', verifiedDomainIds: ['d1'] });
    await expect(
      foreign.service.startCheckout('u', 'ws-1', 2, ['d1', 'other']),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(foreign.provider.createSubscriptionCheckout).not.toHaveBeenCalled();
  });

  it('checkout without a domain choice behaves as before', async () => {
    const t = build({ tier: 'FREE' });
    await t.service.startCheckout('u', 'ws-1', 2);
    expect(t.provider.createSubscriptionCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ quantity: 2, domainIds: undefined }),
    );
  });

  it('getSelectedDomains: returns only chosen domains that are still verified in this workspace', async () => {
    const t = build({
      chosenAtCheckout: ['d1', 'gone'],
      verifiedDomainIds: ['d1'],
    });
    await expect(t.service.getSelectedDomains('u', 'ws-1')).resolves.toEqual({
      domainIds: ['d1'],
    });
    expect(t.provider.getSelectedDomainIds).toHaveBeenCalledWith({
      providerSubscriptionId: 'ps_1',
    });
  });

  it('changeQuantity: cannot go below protected domains; provider first, then database', async () => {
    const low = build({ protectedNow: 3 });
    await expect(
      low.service.changeQuantity('u', 'ws-1', 2),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(low.provider.updateSubscriptionQuantity).not.toHaveBeenCalled();

    const ok = build({ protectedNow: 1, eligible: 5 });
    await ok.service.changeQuantity('u', 'ws-1', 4);
    expect(ok.provider.updateSubscriptionQuantity).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      providerSubscriptionId: 'ps_1',
      quantity: 4,
    });
    expect(ok.prisma.subscriptions.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: { domain_count: 4 },
    });
  });

  it('changeQuantity: an increase returns the Stripe confirmation URL and does not touch domain_count', async () => {
    const t = build({ protectedNow: 1, eligible: 5 });
    (t.provider.updateSubscriptionQuantity as jest.Mock).mockResolvedValueOnce({
      status: 'REQUIRES_PAYMENT',
      paymentUrl: 'https://billing.stripe.com/p/session/x',
    });
    const res = await t.service.changeQuantity('u', 'ws-1', 4);
    expect(t.prisma.subscriptions.update).not.toHaveBeenCalled();
    expect(res.quantityChange).toEqual({
      status: 'REQUIRES_PAYMENT',
      requestedQuantity: 4,
      paymentUrl: 'https://billing.stripe.com/p/session/x',
    });
  });

  it('changeQuantity refuses a lapsed subscription (no recurring entitlement)', async () => {
    await expect(
      build({ tier: 'FREE' }).service.changeQuantity('u', 'ws-1', 2),
    ).rejects.toThrow();
  });

  it('cancellation is at period end and records an audit entry', async () => {
    const { service, provider, prisma } = build();
    await service.cancelAtPeriodEnd('u', 'ws-1');
    expect(provider.cancelSubscriptionAtPeriodEnd).toHaveBeenCalledWith({
      providerSubscriptionId: 'ps_1',
    });
    expect(prisma.subscriptions.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: { cancel_at_period_end: true },
    });
    expect(prisma.audit_logs.create).toHaveBeenCalled();
  });

  describe('applyProviderState (idempotent provider events)', () => {
    const state = {
      workspaceId: 'ws-1',
      provider: 'TESTPAY',
      providerSubscriptionId: 'ps_9',
      status: 'ACTIVE' as const,
      quantity: 2,
      currentPeriodEnd: new Date('2027-01-16T00:00:00Z'),
      purchaserUserId: 'owner-1',
    };

    it('creates a workspace-owned subscription the first time', async () => {
      const { service, tx } = build();
      const res = await service.applyProviderState(state);
      expect(res).toMatchObject({ created: true, subscriptionId: 'sub-new' });
      expect(tx.subscriptions.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          workspace_id: 'ws-1',
          user_id: 'owner-1',
          provider: 'TESTPAY',
          provider_subscription_id: 'ps_9',
          domain_count: 2,
        }) as unknown,
      });
    });

    it('replaying the same event updates in place and never creates a second subscription', async () => {
      const { service, tx } = build({
        existingByProvider: { id: 'sub-1', workspace_id: 'ws-1' },
      });
      const a = await service.applyProviderState(state);
      const b = await service.applyProviderState(state);
      expect(a.created).toBe(false);
      expect(b.created).toBe(false);
      expect(tx.subscriptions.create).not.toHaveBeenCalled();
    });

    it('cancellation stamps canceled_at (history is kept, nothing is deleted)', async () => {
      const { service, tx } = build({
        existingByProvider: { id: 'sub-1', workspace_id: 'ws-1' },
      });
      await service.applyProviderState({ ...state, status: 'CANCELED' });
      const updateMock = tx.subscriptions.update as jest.Mock<
        unknown,
        [{ data: { canceled_at: Date | null; status: string } }]
      >;
      const call = updateMock.mock.calls[0][0];
      expect(call.data.status).toBe('CANCELED');
      expect(call.data.canceled_at).toBeInstanceOf(Date);
    });

    it('a provider subscription cannot be re-pointed at another workspace', async () => {
      const { service } = build({
        existingByProvider: { id: 'sub-1', workspace_id: 'ws-OTHER' },
      });
      await expect(service.applyProviderState(state)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('first sight without a purchaser is refused', async () => {
      const { service } = build();
      await expect(
        service.applyProviderState({ ...state, purchaserUserId: undefined }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('startCheckout duplicate subscription guard (P1-01)', () => {
    it.each(['INCOMPLETE', 'UNPAID', 'PAUSED', 'PAST_DUE'] as const)(
      'refuses a second Protect checkout when an existing subscription has status %s even if tier is FREE',
      async (status) => {
        const { service, entitlements, provider } = build({ tier: 'FREE' });
        (entitlements.getWorkspaceEntitlements as jest.Mock).mockResolvedValue({
          tier: 'FREE',
          maxSavedDomains: 25,
          subscription: { id: 'sub-existing', status },
        });
        await expect(
          service.startCheckout('u-1', 'ws-1', 1),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(provider.createSubscriptionCheckout).not.toHaveBeenCalled();
      },
    );

    it.each(['CANCELED', 'INCOMPLETE_EXPIRED'] as const)(
      'allows a new Protect checkout when the previous subscription is terminal (%s)',
      async (status) => {
        const { service, entitlements, provider } = build({ tier: 'FREE' });
        (entitlements.getWorkspaceEntitlements as jest.Mock).mockResolvedValue({
          tier: 'FREE',
          maxSavedDomains: 25,
          subscription: { id: 'sub-old', status },
        });
        await expect(service.startCheckout('u-1', 'ws-1', 1)).resolves.toEqual({
          checkoutUrl: 'https://pay.example.test/c/1',
        });
        expect(provider.createSubscriptionCheckout).toHaveBeenCalledTimes(1);
      },
    );
  });
});
