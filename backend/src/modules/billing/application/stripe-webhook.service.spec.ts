import { DoneForYouOrdersService } from '../../done-for-you/application/done-for-you-orders.service';
import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import Stripe from 'stripe';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StripeWebhookService } from './stripe-webhook.service';
import { SubscriptionsService } from './subscriptions.service';

const SECRET = 'whsec_testsecret123';
// A real SDK instance is used for signature work only; no network call is made in these tests.
const realStripe = new Stripe('sk_test_unit');

function signed(payload: object, secret = SECRET) {
  const body = JSON.stringify(payload);
  const header = realStripe.webhooks.generateTestHeaderString({
    payload: body,
    secret,
  });
  return { raw: Buffer.from(body), header };
}

const event = (type: string, object: unknown, id = 'evt_1') => ({
  id,
  object: 'event',
  type,
  data: { object },
});

function build(opts: { retrieve?: jest.Mock; configured?: boolean } = {}) {
  const retrieve =
    opts.retrieve ??
    jest.fn().mockResolvedValue({
      id: 'sub_1',
      status: 'active',
      customer: 'cus_1',
      cancel_at_period_end: false,
      canceled_at: null,
      metadata: { workspaceId: 'ws-1', purchaserUserId: 'u-1' },
      items: {
        data: [
          {
            quantity: 2,
            price: { id: 'price_1' },
            current_period_start: 1_800_000_000,
            current_period_end: 1_802_592_000,
          },
        ],
      },
    });
  const stripe =
    opts.configured === false
      ? null
      : ({
          webhooks: realStripe.webhooks,
          subscriptions: { retrieve },
        } as unknown as Stripe);
  const applyProviderState = jest
    .fn()
    .mockResolvedValue({ created: true, subscriptionId: 'sub-1' });
  const paymentsCreate = jest.fn().mockResolvedValue({});
  const prisma = {
    subscriptions: {
      findFirst: jest.fn().mockResolvedValue({ id: 'local-sub' }),
    },
    payments: { create: paymentsCreate },
  } as unknown as PrismaService;
  const config = {
    mode: 'test',
    secretKey: 'sk_test_x',
    publishableKey: null,
    webhookSecret: SECRET,
    protectPriceId: null,
    doneForYouPriceId: null,
  } as const;
  const service = new StripeWebhookService(
    prisma,
    {
      withProviderSubscriptionLock: (_id: string, fn: () => Promise<unknown>) =>
        fn(),
      expectedProtectPriceId: () => null,
      applyProviderState,
      autoActivateChosenDomains: jest.fn().mockResolvedValue(0),
      fulfilActivationIntents: jest.fn().mockResolvedValue(null),
    } as unknown as SubscriptionsService,
    config,
    stripe,
    {} as DoneForYouOrdersService,
  );
  return { service, retrieve, applyProviderState, paymentsCreate };
}

describe('StripeWebhookService.verify', () => {
  it('accepts a correctly signed raw body', () => {
    const { service } = build();
    const { raw, header } = signed(event('customer.subscription.updated', {}));
    expect(service.verify(raw, header).id).toBe('evt_1');
  });

  it('rejects a wrong secret, a tampered body, a missing header and a non-raw body (400)', () => {
    const { service } = build();
    const good = signed(event('x', {}));
    const bad = signed(event('x', {}), 'whsec_other');
    expect(() => service.verify(bad.raw, bad.header)).toThrow(
      BadRequestException,
    );
    expect(() =>
      service.verify(Buffer.from(good.raw.toString() + ' '), good.header),
    ).toThrow(BadRequestException);
    expect(() => service.verify(good.raw, undefined)).toThrow(
      BadRequestException,
    );
    expect(() => service.verify({ any: 'object' }, good.header)).toThrow(
      BadRequestException,
    );
  });

  it('rejects an old timestamp (replay outside the tolerance window)', () => {
    const { service } = build();
    const body = JSON.stringify(event('x', {}));
    const header = realStripe.webhooks.generateTestHeaderString({
      payload: body,
      secret: SECRET,
      timestamp: Math.floor(Date.now() / 1000) - 3600,
    });
    expect(() => service.verify(Buffer.from(body), header)).toThrow(
      BadRequestException,
    );
  });

  it('is unavailable (503) when Stripe is not configured', () => {
    const { service } = build({ configured: false });
    expect(() => service.verify(Buffer.from('{}'), 'x')).toThrow(
      ServiceUnavailableException,
    );
  });
});

describe('StripeWebhookService.handle', () => {
  it('syncs the CURRENT Stripe state (not the event payload) on subscription events', async () => {
    const { service, retrieve, applyProviderState } = build();
    // The event payload carries a stale status; the handler must ignore it.
    const out = await service.handle(
      event('customer.subscription.updated', {
        id: 'sub_1',
        status: 'incomplete',
      }) as unknown as Stripe.Event,
    );
    expect(out.handled).toBe(true);
    expect(retrieve).toHaveBeenCalledWith('sub_1');
    expect(applyProviderState).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'ws-1',
        provider: 'STRIPE',
        providerSubscriptionId: 'sub_1',
        status: 'ACTIVE',
        quantity: 2,
        purchaserUserId: 'u-1',
      }),
    );
  });

  it('handles checkout.session.completed for subscriptions and skips other modes', async () => {
    const { service, applyProviderState } = build();
    await service.handle(
      event('checkout.session.completed', {
        mode: 'subscription',
        subscription: 'sub_1',
      }) as unknown as Stripe.Event,
    );
    expect(applyProviderState).toHaveBeenCalledTimes(1);
    const out = await service.handle(
      event('checkout.session.completed', {
        mode: 'setup',
        subscription: null,
      }) as unknown as Stripe.Event,
    );
    expect(out.handled).toBe(false);
    expect(applyProviderState).toHaveBeenCalledTimes(1);
  });

  it('ignores subscriptions that were not created by this application', async () => {
    const retrieve = jest.fn().mockResolvedValue({
      id: 'sub_x',
      status: 'active',
      customer: 'c',
      metadata: {},
      cancel_at_period_end: false,
      canceled_at: null,
      items: { data: [{ quantity: 1, price: { id: 'p' } }] },
    });
    const { service, applyProviderState } = build({ retrieve });
    const out = await service.handle(
      event('customer.subscription.created', {
        id: 'sub_x',
      }) as unknown as Stripe.Event,
    );
    expect(out).toEqual({ handled: false, reason: 'no workspace metadata' });
    expect(applyProviderState).not.toHaveBeenCalled();
  });

  it('propagates provider read failures so Stripe retries the delivery', async () => {
    const { service } = build({
      retrieve: jest.fn().mockRejectedValue(new Error('network')),
    });
    await expect(
      service.handle(
        event('customer.subscription.updated', {
          id: 'sub_1',
        }) as unknown as Stripe.Event,
      ),
    ).rejects.toThrow('network');
  });

  it('records a paid invoice once: replaying the same event id is a no-op', async () => {
    const { service, paymentsCreate } = build();
    const invoice = {
      amount_paid: 1200,
      amount_due: 1200,
      currency: 'gbp',
      hosted_invoice_url: 'https://x',
      parent: { subscription_details: { subscription: 'sub_1' } },
    };
    await service.handle(
      event('invoice.paid', invoice, 'evt_pay') as unknown as Stripe.Event,
    );
    expect(paymentsCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        stripe_event_id: 'evt_pay',
        status: 'SUCCEEDED',
        amount_minor: 1200,
        currency: 'GBP',
        subscription_id: 'local-sub',
      }) as Record<string, unknown>,
    });
    paymentsCreate.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 't',
      }),
    );
    await expect(
      service.handle(
        event('invoice.paid', invoice, 'evt_pay') as unknown as Stripe.Event,
      ),
    ).resolves.toEqual({ handled: true });
  });

  it('records a failed payment and still syncs the (past due) state', async () => {
    const { service, paymentsCreate } = build();
    await service.handle(
      event(
        'invoice.payment_failed',
        {
          amount_paid: 0,
          amount_due: 900,
          currency: 'gbp',
          hosted_invoice_url: null,
          subscription: 'sub_1',
        },
        'evt_fail',
      ) as unknown as Stripe.Event,
    );
    expect(paymentsCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: 'FAILED',
        amount_minor: 900,
      }) as Record<string, unknown>,
    });
  });

  it('ignores event types it does not use', async () => {
    const { service, retrieve } = build();
    const out = await service.handle(
      event('customer.created', {}) as unknown as Stripe.Event,
    );
    expect(out.handled).toBe(false);
    expect(retrieve).not.toHaveBeenCalled();
  });
});
