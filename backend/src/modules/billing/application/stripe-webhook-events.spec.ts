import { DoneForYouOrdersService } from '../../done-for-you/application/done-for-you-orders.service';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type Stripe from 'stripe';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StripeWebhookService } from './stripe-webhook.service';
import { SubscriptionsService } from './subscriptions.service';

const dup = () =>
  new Prisma.PrismaClientKnownRequestError('dup', {
    code: 'P2002',
    clientVersion: 'x',
  });

function ev(type: string, object: unknown, id = 'evt_1'): Stripe.Event {
  return {
    id,
    type,
    object: 'event',
    data: { object },
  } as unknown as Stripe.Event;
}

function build(
  over: {
    logCreate?: jest.Mock;
    logFind?: unknown;
    charge?: Record<string, unknown>;
    refunds?: Array<Record<string, unknown>>;
    order?: unknown;
    subscription?: unknown;
    paymentsCreate?: jest.Mock;
  } = {},
) {
  const logUpdate = jest.fn().mockResolvedValue({});
  const prisma = {
    billing_webhook_events: {
      create: over.logCreate ?? jest.fn().mockResolvedValue({ id: 'log-1' }),
      findUnique: jest.fn().mockResolvedValue(over.logFind ?? null),
      update: logUpdate,
    },
    orders: {
      findFirst: jest.fn().mockResolvedValue(over.order ?? null),
      update: jest.fn().mockResolvedValue({}),
    },
    service_jobs: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    subscriptions: {
      findFirst: jest.fn().mockResolvedValue(over.subscription ?? null),
    },
    payments: {
      create: over.paymentsCreate ?? jest.fn().mockResolvedValue({}),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    audit_logs: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest
      .fn()
      .mockImplementation((fn: (tx: unknown) => Promise<unknown>) =>
        fn(prisma),
      ),
  } as Record<string, any>;
  const stripe = {
    charges: {
      retrieve: jest.fn().mockResolvedValue({
        id: 'ch_1',
        amount: 14900,
        amount_refunded: 14900,
        payment_intent: 'pi_1',
        customer: 'cus_1',
        ...over.charge,
      }),
    },
    refunds: {
      list: jest.fn().mockResolvedValue({
        data: over.refunds ?? [
          { id: 're_1', status: 'succeeded', amount: 14900, currency: 'gbp' },
        ],
      }),
    },
  } as unknown as Stripe;
  const doneForYou = {
    markPaid: jest.fn().mockResolvedValue({ handled: true }),
    markCheckoutExpired: jest.fn().mockResolvedValue({ handled: true }),
    recordPaymentFailure: jest.fn().mockResolvedValue({ handled: true }),
    notifyRefund: jest.fn().mockResolvedValue(undefined),
  };
  const sessionsRetrieve = jest.fn().mockResolvedValue({
    id: 'cs_1',
    payment_status: 'paid',
    amount_total: 14900,
    currency: 'gbp',
    metadata: {
      orderId: 'ord-1',
      workspaceId: 'ws-1',
      product: 'DONE_FOR_YOU',
    },
    payment_intent: {
      id: 'pi_1',
      latest_charge: { id: 'ch_1', receipt_url: 'https://r' },
    },
  });
  (stripe as unknown as { checkout: unknown }).checkout = {
    sessions: { retrieve: sessionsRetrieve },
  };
  const service = new StripeWebhookService(
    prisma as unknown as PrismaService,
    {} as SubscriptionsService,
    null,
    stripe,
    doneForYou as unknown as DoneForYouOrdersService,
  );
  return { service, prisma, logUpdate, doneForYou, sessionsRetrieve };
}

describe('StripeWebhookService.process (event log)', () => {
  it('acknowledges an already processed event without handling it again', async () => {
    const { service, prisma } = build({
      logCreate: jest.fn().mockRejectedValue(dup()),
      logFind: { id: 'log-1', processed_at: new Date() },
    });
    const spy = jest.spyOn(service, 'handle');
    const out = await service.process(ev('charge.refunded', { id: 'ch_1' }));
    expect(out).toEqual({ handled: true, reason: 'duplicate event' });
    expect(spy).not.toHaveBeenCalled();
    expect(prisma.payments.create).not.toHaveBeenCalled();
  });

  it('retries an event whose earlier attempt failed, then marks it processed', async () => {
    const { service, logUpdate } = build({
      logCreate: jest.fn().mockRejectedValue(dup()),
      logFind: { id: 'log-1', processed_at: null },
    });
    jest.spyOn(service, 'handle').mockResolvedValue({ handled: true });
    await service.process(ev('invoice.paid', {}));
    expect(logUpdate).toHaveBeenCalledWith({
      where: { id: 'log-1' },
      data: { processed_at: expect.any(Date) as Date, error: null },
    });
  });

  it('records the failure and rethrows so Stripe retries', async () => {
    const { service, logUpdate } = build();
    jest.spyOn(service, 'handle').mockRejectedValue(new Error('boom'));
    await expect(service.process(ev('invoice.paid', {}))).rejects.toThrow(
      'boom',
    );
    expect(logUpdate).toHaveBeenCalledWith({
      where: { id: 'log-1' },
      data: { error: 'boom' },
    });
  });
});

describe('StripeWebhookService permanent reconciliation failures (unit tests, mocked)', () => {
  it('acknowledges a permanent failure, marks NEEDS_REVIEW and writes an audit entry', async () => {
    const { service, logUpdate, prisma } = build();
    jest
      .spyOn(service, 'handle')
      .mockRejectedValue(
        new ConflictException(
          'The subscription change violates workspace billing rules.',
        ),
      );
    const out = await service.process(ev('checkout.session.completed', {}));
    expect(out).toEqual({ handled: false, reason: 'reconciliation required' });
    expect(logUpdate).toHaveBeenCalledWith({
      where: { id: 'log-1' },
      data: expect.objectContaining({
        reconciliation_status: 'NEEDS_REVIEW',
        processed_at: expect.any(Date) as Date,
      }) as unknown,
    });
    expect(prisma.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'billing.webhook_reconciliation_required',
      }) as unknown,
    });
  });

  it('keeps transient errors as failures so Stripe retries', async () => {
    const { service, prisma } = build();
    jest.spyOn(service, 'handle').mockRejectedValue(new Error('ECONNRESET'));
    await expect(service.process(ev('invoice.paid', {}))).rejects.toThrow(
      'ECONNRESET',
    );
    expect(prisma.audit_logs.create).not.toHaveBeenCalled();
  });

  it('replays a stored event and marks it RESOLVED; refuses a redacted payload', async () => {
    const { service, logUpdate, prisma } = build();
    jest.spyOn(service, 'handle').mockResolvedValue({ handled: true });
    (prisma.billing_webhook_events.findUnique as jest.Mock).mockResolvedValue({
      id: 'log-1',
      provider: 'STRIPE',
      processed_at: new Date(),
      payload_redacted_at: null,
      payload: ev('invoice.paid', {}),
    });
    await service.replayStoredEvent('log-1');
    expect(logUpdate).toHaveBeenCalledWith({
      where: { id: 'log-1' },
      data: expect.objectContaining({
        reconciliation_status: 'RESOLVED',
        error: null,
      }) as unknown,
    });
    (prisma.billing_webhook_events.findUnique as jest.Mock).mockResolvedValue({
      id: 'log-1',
      provider: 'STRIPE',
      payload_redacted_at: new Date(),
      payload: {},
    });
    await expect(service.replayStoredEvent('log-1')).rejects.toThrow(
      /redacted/,
    );
  });

  it('records invoice.payment_action_required in the audit log', async () => {
    const { service, prisma } = build({
      subscription: { id: 'local-sub', workspace_id: 'ws-1' },
    });
    (service as unknown as { syncSubscription: unknown }).syncSubscription =
      jest.fn().mockResolvedValue({ handled: true });
    const out = await service.handle(
      ev('invoice.payment_action_required', {
        id: 'in_1',
        subscription: 'sub_1',
        amount_due: 900,
        currency: 'gbp',
      }),
    );
    expect(out.handled).toBe(true);
    expect(prisma.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'billing.payment_action_required',
        entity_id: 'local-sub',
      }) as unknown,
    });
  });
});

describe('StripeWebhookService refunds', () => {
  it('records a succeeded refund against the order and marks it REFUNDED', async () => {
    const { service, prisma } = build({ order: { id: 'ord-1' } });
    const out = await service.handle(ev('charge.refunded', { id: 'ch_1' }));
    expect(out.handled).toBe(true);
    expect(prisma.payments.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        order_id: 'ord-1',
        subscription_id: null,
        stripe_event_id: 'refund:re_1',
        status: 'REFUNDED',
        method: 'refund',
        amount_minor: 14900,
      }) as unknown,
    });
    expect(prisma.orders.update).toHaveBeenCalledWith({
      where: { id: 'ord-1' },
      data: { status: 'REFUNDED' },
    });
    expect(prisma.service_jobs.updateMany).toHaveBeenCalledWith({
      where: {
        order_id: 'ord-1',
        status: { notIn: ['DONE', 'CANCELED'] },
      },
      data: { status: 'CANCELED' },
    });
  });

  it('partial refund marks the order PARTIALLY_REFUNDED', async () => {
    const { service, prisma } = build({
      order: { id: 'ord-1' },
      charge: { amount_refunded: 5000 },
    });
    await service.handle(ev('charge.refunded', { id: 'ch_1' }));
    expect(prisma.orders.update).toHaveBeenCalledWith({
      where: { id: 'ord-1' },
      data: { status: 'PARTIALLY_REFUNDED' },
    });
    expect(prisma.service_jobs.updateMany).not.toHaveBeenCalled();
  });

  it('attributes subscription refunds by invoice subscription first, then falls back to latest customer subscription (P2-01)', async () => {
    const { service, prisma } = build({
      subscription: { id: 'sub-exact' },
      charge: {
        invoice: { subscription: 'sub_stripe_2' },
      },
    });
    await service.handle(ev('charge.refunded', { id: 'ch_1' }));
    expect(prisma.subscriptions.findFirst).toHaveBeenCalledWith({
      where: {
        provider: 'STRIPE',
        provider_subscription_id: 'sub_stripe_2',
      },
      select: { id: true },
    });
    expect(prisma.payments.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subscription_id: 'sub-exact',
        order_id: null,
      }) as unknown,
    });
  });

  it('falls back to the workspace subscription by customer ordered by newest and does not touch orders', async () => {
    const { service, prisma } = build({ subscription: { id: 'sub-1' } });
    await service.handle(ev('charge.refunded', { id: 'ch_1' }));
    expect(prisma.subscriptions.findFirst).toHaveBeenCalledWith({
      where: { provider: 'STRIPE', provider_customer_id: 'cus_1' },
      orderBy: { created_at: 'desc' },
      select: { id: true },
    });
    expect(prisma.payments.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subscription_id: 'sub-1',
        order_id: null,
      }) as unknown,
    });
    expect(prisma.orders.update).not.toHaveBeenCalled();
  });

  it('refund.updated syncs through the charge; replays are no-ops; pending/failed refunds are not recorded', async () => {
    const { service, prisma, doneForYou } = build({
      order: { id: 'ord-1' },
      refunds: [
        { id: 're_1', status: 'succeeded', amount: 100, currency: 'gbp' },
        { id: 're_2', status: 'failed', amount: 100, currency: 'gbp' },
        { id: 're_3', status: 'pending', amount: 100, currency: 'gbp' },
      ],
    });
    const out = await service.handle(
      ev('refund.updated', { id: 're_1', charge: 'ch_1' }),
    );
    expect(out.handled).toBe(true);
    expect(prisma.payments.create).toHaveBeenCalledTimes(1);
    expect(prisma.audit_logs.create).toHaveBeenCalledTimes(1);
    expect(doneForYou.notifyRefund).toHaveBeenCalledWith('ord-1', 14900);

    // Replay: the ledger row already exists, so nothing is created again.
    prisma.payments.findFirst.mockResolvedValue({ id: 'p1' });
    prisma.payments.create.mockClear();
    await service.handle(ev('refund.updated', { id: 're_1', charge: 'ch_1' }));
    expect(prisma.payments.create).not.toHaveBeenCalled();
  });

  it('does not attribute a Done for You charge to the customer subscription', async () => {
    const { service, prisma } = build({
      subscription: { id: 'sub-1' },
      charge: { payment_intent: 'pi_x', metadata: { product: 'DONE_FOR_YOU' } },
    });
    const out = await service.handle(ev('charge.refunded', { id: 'ch_1' }));
    expect(out.handled).toBe(false);
    expect(prisma.payments.create).not.toHaveBeenCalled();
  });

  it('records a dispute against the order in the audit log without changing its status', async () => {
    const { service, prisma } = build({ order: { id: 'ord-1' } });
    const out = await service.handle(
      ev('charge.dispute.created', {
        id: 'dp_1',
        charge: 'ch_1',
        payment_intent: 'pi_1',
        status: 'needs_response',
        reason: 'fraudulent',
        amount: 14900,
        currency: 'gbp',
        evidence_details: { due_by: 1_800_000_000 },
      }),
    );
    expect(out.handled).toBe(true);
    expect(prisma.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'billing.dispute_created',
        entity_type: 'order',
        entity_id: 'ord-1',
      }),
    });
    expect(prisma.orders.update).not.toHaveBeenCalled();
  });

  it('matches a refund to its order through the stored charge id even when nothing else links them', async () => {
    const { service, prisma } = build({
      order: { id: 'ord-9' },
      charge: { payment_intent: null, customer: null, metadata: {} },
    });
    prisma.payments.findFirst
      .mockResolvedValueOnce({ order_id: 'ord-9' }) // charge-id lookup
      .mockResolvedValue(null); // refund replay checks
    const out = await service.handle(ev('charge.refunded', { id: 'ch_1' }));
    expect(out.handled).toBe(true);
    expect(prisma.payments.findFirst).toHaveBeenCalledWith({
      where: { provider_charge_id: 'ch_1', order_id: { not: null } },
      select: { order_id: true },
    });
    expect(prisma.payments.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        order_id: 'ord-9',
        provider_charge_id: 'ch_1',
      }),
    });
  });

  it('ignores refunds it cannot tie to an order or workspace subscription', async () => {
    const { service, prisma } = build();
    const out = await service.handle(ev('charge.refunded', { id: 'ch_1' }));
    expect(out.handled).toBe(false);
    expect(prisma.payments.create).not.toHaveBeenCalled();
  });
});

describe('StripeWebhookService Done for You dispatch', () => {
  it('re-reads the paid session from Stripe and marks the order paid', async () => {
    const { service, doneForYou, sessionsRetrieve } = build();
    const out = await service.handle(
      ev(
        'checkout.session.completed',
        { id: 'cs_1', mode: 'payment' },
        'evt_p',
      ),
    );
    expect(out.handled).toBe(true);
    expect(sessionsRetrieve).toHaveBeenCalledWith('cs_1', {
      expand: ['payment_intent.latest_charge'],
    });
    expect(doneForYou.markPaid).toHaveBeenCalledWith({
      eventId: 'evt_p',
      sessionId: 'cs_1',
      orderId: 'ord-1',
      workspaceId: 'ws-1',
      paymentIntentId: 'pi_1',
      paymentStatus: 'paid',
      amountTotal: 14900,
      currency: 'gbp',
      receiptUrl: 'https://r',
      chargeId: 'ch_1',
    });
  });

  it('ignores payment checkouts it did not create', async () => {
    const { service, doneForYou, sessionsRetrieve } = build();
    sessionsRetrieve.mockResolvedValue({ id: 'cs_x', metadata: {} });
    const out = await service.handle(
      ev('checkout.session.completed', { id: 'cs_x', mode: 'payment' }),
    );
    expect(out.handled).toBe(false);
    expect(doneForYou.markPaid).not.toHaveBeenCalled();
  });

  it('routes expiry and payment failure by the order metadata', async () => {
    const { service, doneForYou } = build();
    await service.handle(
      ev('checkout.session.expired', {
        id: 'cs_1',
        mode: 'payment',
        metadata: { orderId: 'ord-1' },
      }),
    );
    expect(doneForYou.markCheckoutExpired).toHaveBeenCalledWith(
      'ord-1',
      'cs_1',
    );
    await service.handle(
      ev(
        'payment_intent.payment_failed',
        {
          amount: 14900,
          currency: 'gbp',
          metadata: { orderId: 'ord-1', workspaceId: 'ws-1' },
        },
        'evt_f',
      ),
    );
    expect(doneForYou.recordPaymentFailure).toHaveBeenCalledWith({
      eventId: 'evt_f',
      orderId: 'ord-1',
      workspaceId: 'ws-1',
      amountMinor: 14900,
      currency: 'gbp',
    });
    const none = await service.handle(
      ev('payment_intent.payment_failed', { metadata: {} }),
    );
    expect(none.handled).toBe(false);
  });
});
