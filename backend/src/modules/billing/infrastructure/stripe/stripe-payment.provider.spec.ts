import { BadGatewayException } from '@nestjs/common';
import type Stripe from 'stripe';
import { StripePaymentProvider } from './stripe-payment.provider';

function make(over: Partial<Record<string, jest.Mock>> = {}) {
  const create =
    over.create ??
    jest.fn().mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/x' });
  const retrieve =
    over.retrieve ??
    jest.fn().mockResolvedValue({ items: { data: [{ id: 'si_1' }] } });
  const customersCreate =
    over.customersCreate ?? jest.fn().mockResolvedValue({ id: 'cus_new' });
  const portalCreate =
    over.portalCreate ??
    jest.fn().mockResolvedValue({ url: 'https://portal/x' });
  const invoicesList =
    over.invoicesList ??
    jest.fn().mockResolvedValue({
      data: [
        {
          id: 'in_1',
          number: 'N-1',
          status: 'paid',
          amount_due: 900,
          amount_paid: 900,
          currency: 'gbp',
          created: 1_800_000_000,
          hosted_invoice_url: 'https://inv/1',
          invoice_pdf: 'https://inv/1.pdf',
        },
        { id: 'in_d', status: 'draft', created: 1, currency: 'gbp' },
      ],
    });
  const update = over.update ?? jest.fn().mockResolvedValue({});
  const pricesRetrieve =
    over.pricesRetrieve ??
    jest.fn().mockResolvedValue({
      active: true,
      type: 'recurring',
      recurring: {
        interval: 'month',
        interval_count: 1,
        usage_type: 'licensed',
      },
      billing_scheme: 'per_unit',
      unit_amount: 900,
      currency: 'gbp',
    });
  const stripe = {
    prices: { retrieve: pricesRetrieve },
    billingPortal: { sessions: { create: portalCreate } },
    invoices: { list: invoicesList },
    checkout: { sessions: { create } },
    subscriptions: { retrieve, update },
    customers: { create: customersCreate },
  } as unknown as Stripe;
  return {
    provider: new StripePaymentProvider(
      stripe,
      'price_test',
      'https://app.example.test/',
    ),
    create,
    pricesRetrieve,
    portalCreate,
    invoicesList,
    customersCreate,
    retrieve,
    update,
  };
}

describe('StripePaymentProvider (step 2)', () => {
  it.each([
    ['amount', { unit_amount: 1000 }],
    ['currency', { currency: 'usd' }],
    [
      'interval',
      {
        recurring: {
          interval: 'year',
          interval_count: 1,
          usage_type: 'licensed',
        },
      },
    ],
    ['inactive', { active: false }],
    ['scheme', { billing_scheme: 'tiered' }],
  ])(
    'refuses checkout when the Protect price has the wrong %s',
    async (_n, patch) => {
      const base = {
        active: true,
        type: 'recurring',
        recurring: {
          interval: 'month',
          interval_count: 1,
          usage_type: 'licensed',
        },
        billing_scheme: 'per_unit',
        unit_amount: 900,
        currency: 'gbp',
      };
      const { provider, create } = make({
        pricesRetrieve: jest.fn().mockResolvedValue({ ...base, ...patch }),
      });
      await expect(
        provider.createSubscriptionCheckout({
          workspaceId: 'w',
          customerId: 'cus_1',
          quantity: 1,
          purchaserUserId: 'u',
        }),
      ).rejects.toMatchObject({
        response: { code: 'PAYMENT_PRICE_MISCONFIGURED' },
      });
      expect(create).not.toHaveBeenCalled();
    },
  );

  it('verifies the price once, then reuses the result', async () => {
    const { provider, pricesRetrieve } = make();
    const input = {
      workspaceId: 'w',
      customerId: 'cus_1',
      quantity: 1,
      purchaserUserId: 'u',
    };
    await provider.createSubscriptionCheckout(input);
    await provider.createSubscriptionCheckout(input);
    expect(pricesRetrieve).toHaveBeenCalledTimes(1);
  });

  it('creates a portal session returning to the workspace billing page', async () => {
    const { provider, portalCreate } = make();
    await expect(
      provider.createPortalSession({
        customerId: 'cus_1',
        workspaceId: 'ws-1',
      }),
    ).resolves.toEqual({ url: 'https://portal/x' });
    expect(portalCreate).toHaveBeenCalledWith({
      customer: 'cus_1',
      return_url: 'https://app.example.test/dashboard/workspaces/ws-1/billing',
    });
  });

  it('lists invoices without drafts', async () => {
    const { provider } = make();
    const out = await provider.listInvoices({ customerId: 'cus_1', limit: 10 });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      id: 'in_1',
      currency: 'GBP',
      hostedInvoiceUrl: 'https://inv/1',
    });
  });
});

describe('StripePaymentProvider', () => {
  it('creates one customer per workspace using a workspace-scoped idempotency key', async () => {
    const { provider, customersCreate } = make();
    const out = await provider.createCustomer({
      workspaceId: 'ws-1',
      email: 'owner@example.test',
      name: 'Shop',
    });
    expect(out.customerId).toBe('cus_new');
    expect(customersCreate).toHaveBeenCalledWith(
      {
        email: 'owner@example.test',
        name: 'Shop',
        metadata: { workspaceId: 'ws-1' },
      },
      { idempotencyKey: 'workspace-customer-ws-1' },
    );
  });

  it('creates a subscription Checkout Session carrying workspace and purchaser metadata', async () => {
    const { provider, create } = make();
    const out = await provider.createSubscriptionCheckout({
      workspaceId: 'ws-1',
      customerId: 'cus_1',
      quantity: 3,
      purchaserUserId: 'u-1',
    });
    expect(out.checkoutUrl).toBe('https://checkout.stripe.com/c/pay/x');
    const [params, opts] = create.mock.calls[0] as [
      Stripe.Checkout.SessionCreateParams,
      { idempotencyKey: string },
    ];
    expect(params.mode).toBe('subscription');
    expect(params.customer).toBe('cus_1');
    expect(params.line_items).toEqual([{ price: 'price_test', quantity: 3 }]);
    expect(params.metadata).toMatchObject({
      workspaceId: 'ws-1',
      purchaserUserId: 'u-1',
    });
    expect(params.subscription_data?.metadata).toEqual({
      workspaceId: 'ws-1',
      purchaserUserId: 'u-1',
    });
    expect(params.success_url).toBe(
      'https://app.example.test/dashboard/workspaces/ws-1/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}',
    );
    expect(opts.idempotencyKey).toContain('ws-1');
  });

  it('stores chosen domains on the subscription metadata only, and reads them back', async () => {
    const { provider, create, retrieve } = make();
    await provider.createSubscriptionCheckout({
      workspaceId: 'ws-1',
      customerId: 'cus_1',
      quantity: 2,
      purchaserUserId: 'u-1',
      domainIds: ['d-1', 'd-2'],
    });
    const [params] = create.mock.calls[0] as [
      Stripe.Checkout.SessionCreateParams,
    ];
    expect(params.metadata).toMatchObject({
      workspaceId: 'ws-1',
      purchaserUserId: 'u-1',
    });
    expect(params.subscription_data?.metadata).toEqual({
      workspaceId: 'ws-1',
      purchaserUserId: 'u-1',
      protectDomainIds_0: 'd-1,d-2',
    });
    retrieve.mockResolvedValueOnce({
      metadata: { protectDomainIds_0: 'd-1,d-2' },
    });
    await expect(
      provider.getSelectedDomainIds({ providerSubscriptionId: 'sub_1' }),
    ).resolves.toEqual(['d-1', 'd-2']);
  });

  const portalSession = (url = 'https://billing.stripe.com/p/session/x') =>
    jest.fn().mockResolvedValue({ url });
  const quantityMake = (
    sub: Record<string, unknown> = {},
    portal = portalSession(),
  ) =>
    make({
      retrieve: jest.fn().mockResolvedValue({
        customer: 'cus_1',
        items: { data: [{ id: 'si_1', quantity: 2 }] },
        ...sub,
      }),
      update: jest.fn().mockResolvedValue({}),
      portalCreate: portal,
    });
  const input = (quantity: number) => ({
    workspaceId: 'ws-1',
    providerSubscriptionId: 'sub_1',
    quantity,
  });

  it('increase: opens a Stripe confirmation page and never updates the subscription itself', async () => {
    const portal = portalSession();
    const { provider, update } = quantityMake({}, portal);
    await expect(
      provider.updateSubscriptionQuantity(input(3)),
    ).resolves.toEqual({
      status: 'REQUIRES_PAYMENT',
      paymentUrl: 'https://billing.stripe.com/p/session/x',
    });
    expect(update).not.toHaveBeenCalled();
    const params = (portal.mock.calls as unknown[][])[0][0] as {
      customer: string;
      flow_data: {
        type: string;
        subscription_update_confirm: unknown;
        after_completion: { redirect: { return_url: string } };
      };
    };
    expect(params.customer).toBe('cus_1');
    expect(params.flow_data.type).toBe('subscription_update_confirm');
    expect(params.flow_data.subscription_update_confirm).toEqual({
      subscription: 'sub_1',
      items: [{ id: 'si_1', quantity: 3 }],
    });
    expect(params.flow_data.after_completion.redirect.return_url).toContain(
      '/dashboard/workspaces/ws-1/billing',
    );
  });

  it('increase: never returns a non-https payment URL', async () => {
    const { provider } = quantityMake(
      {},
      portalSession('http://evil.example/x'),
    );
    await expect(
      provider.updateSubscriptionQuantity(input(3)),
    ).resolves.toEqual({ status: 'REQUIRES_PAYMENT', paymentUrl: null });
  });

  it('does not open a second confirmation while a change is already pending', async () => {
    const portal = portalSession();
    const { provider, update } = quantityMake(
      {
        pending_update: {},
        latest_invoice: {
          hosted_invoice_url: 'https://invoice.stripe.com/i/p',
        },
      },
      portal,
    );
    await expect(
      provider.updateSubscriptionQuantity(input(5)),
    ).resolves.toEqual({
      status: 'REQUIRES_PAYMENT',
      paymentUrl: 'https://invoice.stripe.com/i/p',
    });
    expect(update).not.toHaveBeenCalled();
    expect(portal).not.toHaveBeenCalled();
  });

  it('decrease: updates with no proration credit and no immediate charge', async () => {
    const { provider, update } = quantityMake({});
    await expect(
      provider.updateSubscriptionQuantity(input(1)),
    ).resolves.toEqual({ status: 'APPLIED' });
    expect(update).toHaveBeenCalledWith('sub_1', {
      items: [{ id: 'si_1', quantity: 1 }],
      proration_behavior: 'none',
    });
  });

  it('cancels at period end', async () => {
    const { provider, update } = make();
    await provider.cancelSubscriptionAtPeriodEnd({
      providerSubscriptionId: 'sub_1',
    });
    expect(update).toHaveBeenCalledWith('sub_1', {
      cancel_at_period_end: true,
    });
  });

  it('turns provider errors into a generic 502 without leaking details', async () => {
    const { provider } = make({
      create: jest
        .fn()
        .mockRejectedValue(new Error('sk_test_secret leaked? card_declined')),
    });
    const err = await provider
      .createSubscriptionCheckout({
        workspaceId: 'w',
        customerId: 'cus_1',
        quantity: 1,
        purchaserUserId: 'u',
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadGatewayException);
    expect((err as Error).message).not.toMatch(/sk_test|card_declined/);
  });

  it('uses a distinct idempotency key when replacing an expired one-time checkout session (P1-02)', async () => {
    const create = jest
      .fn<
        Promise<{ id: string; url: string }>,
        [unknown, { idempotencyKey: string }]
      >()
      .mockResolvedValue({
        id: 'cs_new',
        url: 'https://checkout.stripe.com/c/pay/x',
      });
    const oneTimeStripe = {
      prices: {
        retrieve: jest.fn().mockResolvedValue({
          active: true,
          type: 'one_time',
          billing_scheme: 'per_unit',
          unit_amount: 14900,
          currency: 'gbp',
        }),
      },
      checkout: { sessions: { create } },
    } as unknown as Stripe;
    const provider = new StripePaymentProvider(
      oneTimeStripe,
      'price_test',
      'https://app.example.test',
      { unitMinor: 900, currency: 'GBP' },
      { priceId: 'price_dfy', amountMinor: 14900, currency: 'GBP' },
    );
    await provider.createOneTimeCheckout({
      orderId: 'ord-1',
      workspaceId: 'ws-1',
      customerId: 'cus_1',
      purchaserUserId: 'u-1',
    });
    await provider.createOneTimeCheckout({
      orderId: 'ord-1',
      workspaceId: 'ws-1',
      customerId: 'cus_1',
      purchaserUserId: 'u-1',
      attemptKey: 'cs_expired_1',
    });
    const firstOpts = create.mock.calls[0]?.[1];
    const secondOpts = create.mock.calls[1]?.[1];
    expect(firstOpts?.idempotencyKey).toContain('dfy-checkout-ord-1-initial-');
    expect(secondOpts?.idempotencyKey).toContain(
      'dfy-checkout-ord-1-cs_expired_1-',
    );
    expect(secondOpts?.idempotencyKey).not.toBe(firstOpts?.idempotencyKey);
    // Card only (no delayed methods) and an invoice document for the one-time purchase.
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      mode: 'payment',
      allowed_payment_method_types: ['card'],
      invoice_creation: { enabled: true },
    });
  });
});
