/* eslint-disable @typescript-eslint/no-unsafe-assignment -- jest asymmetric matchers are typed any */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import type Stripe from 'stripe';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { BillingCustomerService } from '../../billing/application/billing-customer.service';
import { DoneForYouJobsService } from './done-for-you-jobs.service';
import { OrderMetadataWriter } from './order-metadata.writer';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { PaymentProviderPort } from '../../billing/application/payment-provider.port';
import {
  DoneForYouOrdersService,
  PaidCheckoutInput,
} from './done-for-you-orders.service';

const ORDER = {
  id: 'ord-1',
  user_id: 'u-1',
  workspace_id: 'ws-1',
  domain_id: 'dom-1',
  domain_name: 'shop.example',
  status: 'PENDING',
  amount_minor: 14900,
  currency: 'GBP',
  provider_checkout_id: null,
  provider_payment_id: null,
};

function build(
  over: {
    role?: 'OWNER' | 'ADMIN';
    domain?: unknown;
    open?: unknown;
    order?: unknown;
    claimed?: number;
    providerCreate?: jest.Mock;
    customerError?: Error;
    txError?: unknown;
    stripe?: unknown;
  } = {},
) {
  const role = over.role ?? 'OWNER';
  const prisma = {
    domains: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          over.domain === undefined
            ? { id: 'dom-1', name: 'shop.example', verified_at: new Date() }
            : over.domain,
        ),
    },
    products: { findFirst: jest.fn().mockResolvedValue({ id: 'prod-dfy' }) },
    users: {
      findUnique: jest.fn().mockResolvedValue({ email: 'owner@example.test' }),
    },
    orders: {
      findFirst: jest
        .fn()
        .mockImplementation((args: { where: { id?: string } }) =>
          Promise.resolve(
            args.where.id ? (over.order ?? null) : (over.open ?? null),
          ),
        ),
      findUnique: jest.fn().mockResolvedValue(over.order ?? ORDER),
      create: jest.fn().mockResolvedValue(ORDER),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: over.claimed ?? 1 }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    payments: { create: jest.fn().mockResolvedValue({}) },
    audit_logs: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
    scans: { findFirst: jest.fn().mockResolvedValue({ id: 'scan-before' }) },
    service_jobs: {
      upsert: jest.fn().mockResolvedValue({}),
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'job-1', status: 'IN_PROGRESS' }),
      update: jest.fn().mockResolvedValue({}),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest
      .fn()
      .mockImplementation((fn: (tx: unknown) => Promise<unknown>) => {
        if (over.txError) {
          return Promise.reject(
            over.txError instanceof Error ? over.txError : new Error('tx'),
          );
        }
        return fn(prisma);
      }),
  };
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
    assertWorkspaceBillingView: jest.fn().mockResolvedValue(undefined),
  } as unknown as EntitlementsService;
  const customers = {
    getOrCreate: over.customerError
      ? jest.fn().mockRejectedValue(over.customerError)
      : jest.fn().mockResolvedValue('cus_1'),
  } as unknown as BillingCustomerService;
  const createOneTimeCheckout =
    over.providerCreate ??
    jest.fn().mockResolvedValue({
      checkoutUrl: 'https://checkout.stripe.com/c/pay/x',
      sessionId: 'cs_1',
    });
  const expireCheckoutSession = jest.fn().mockResolvedValue(undefined);
  const provider = {
    code: 'STRIPE',
    createOneTimeCheckout,
    expireCheckoutSession,
  } as unknown as PaymentProviderPort;
  const config = {
    get: (_k: string, d: number) => d,
  } as unknown as ConfigService;
  const jobs = {
    enqueueStatusEmail: jest.fn().mockResolvedValue(true),
    recordWaiting: jest.fn().mockResolvedValue(undefined),
  };
  const metadataWriter = {
    mergeKey: jest.fn().mockResolvedValue(undefined),
    setKey: jest.fn().mockResolvedValue(undefined),
  };
  const service = new DoneForYouOrdersService(
    prisma as unknown as PrismaService,
    entitlements,
    customers,
    config,
    provider,
    (over.stripe ?? null) as unknown as Stripe | null,
    jobs as unknown as DoneForYouJobsService,
    metadataWriter as unknown as OrderMetadataWriter,
  );
  return {
    service,
    metadataWriter,
    jobs,
    prisma,
    provider,
    customers,
    createOneTimeCheckout,
    expireCheckoutSession,
  };
}

const paid = (over: Partial<PaidCheckoutInput> = {}): PaidCheckoutInput => ({
  eventId: 'evt_1',
  sessionId: 'cs_1',
  orderId: 'ord-1',
  workspaceId: 'ws-1',
  paymentIntentId: 'pi_1',
  paymentStatus: 'paid',
  amountTotal: 14900,
  currency: 'gbp',
  receiptUrl: 'https://receipt',
  ...over,
});

const SCOPE = {
  platforms: ['SHOPIFY'],
  authorisationAccepted: true,
  ip: '203.0.113.5',
};

describe('DoneForYouOrdersService.createOrder', () => {
  it('rejects more than 2 platforms or a missing authorisation before touching anything', async () => {
    const { service, prisma, createOneTimeCheckout } = build();
    await expect(
      service.createOrder('u-1', 'ws-1', 'dom-1', {
        ...SCOPE,
        platforms: ['SHOPIFY', 'KLAVIYO', 'BREVO'],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.createOrder('u-1', 'ws-1', 'dom-1', {
        ...SCOPE,
        authorisationAccepted: false,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.orders.create).not.toHaveBeenCalled();
    expect(createOneTimeCheckout).not.toHaveBeenCalled();
  });

  it('refreshes only the scope key (atomic mergeKey) when an unpaid order is resumed', async () => {
    const { service, metadataWriter } = build({
      open: { ...ORDER, metadata: { agreedFixes: ['x'] } },
    });
    await service.createOrder('u-1', 'ws-1', 'dom-1', SCOPE);
    expect(metadataWriter.mergeKey).toHaveBeenCalledWith(
      'ord-1',
      'scope',
      expect.objectContaining({ platforms: ['SHOPIFY'] }),
    );
  });

  it('serialises find-or-create under an advisory lock and resumes the winner on P2002', async () => {
    const { service, prisma, metadataWriter, createOneTimeCheckout } = build();
    const winner = { ...ORDER, id: 'ord-winner' };
    prisma.orders.findFirst
      .mockResolvedValueOnce(null) // fast path
      .mockResolvedValueOnce(null) // inside the tx
      .mockResolvedValueOnce(winner); // after the race
    prisma.orders.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await service.createOrder('u-1', 'ws-1', 'dom-1', SCOPE);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(metadataWriter.mergeKey).toHaveBeenCalledWith(
      'ord-winner',
      'scope',
      expect.anything(),
    );
    expect(createOneTimeCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: 'ord-winner' }),
    );
  });

  it('resumes an order created by a concurrent call instead of inserting a duplicate', async () => {
    const { service, prisma, metadataWriter } = build();
    prisma.orders.findFirst
      .mockResolvedValueOnce(null) // fast path: nothing yet
      .mockResolvedValueOnce({ ...ORDER, id: 'ord-raced' }); // inside lock
    await service.createOrder('u-1', 'ws-1', 'dom-1', SCOPE);
    expect(prisma.orders.create).not.toHaveBeenCalled();
    expect(metadataWriter.mergeKey).toHaveBeenCalledWith(
      'ord-raced',
      'scope',
      expect.anything(),
    );
  });

  it('stores the platforms and the authorisation on the new order', async () => {
    const { service, prisma } = build();
    await service.createOrder('u-1', 'ws-1', 'dom-1', SCOPE);
    expect(prisma.orders.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        metadata: {
          scope: {
            platforms: ['SHOPIFY'],
            authorisation: expect.objectContaining({
              userId: 'u-1',
              ip: expect.stringMatching(/^[0-9a-f]{64}$/),
              version: expect.any(String),
              acceptedAt: expect.any(String),
            }),
          },
        },
      }),
    });
  });

  it('is OWNER-only and touches nothing otherwise', async () => {
    const { service, prisma, createOneTimeCheckout } = build({
      role: 'ADMIN',
    });
    await expect(
      service.createOrder('u', 'ws-1', 'dom-1', SCOPE),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.orders.create).not.toHaveBeenCalled();
    expect(createOneTimeCheckout).not.toHaveBeenCalled();
  });

  it('rejects a domain of another workspace or an unverified one', async () => {
    await expect(
      build({ domain: null }).service.createOrder('u', 'ws-1', 'dom-x', SCOPE),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      build({
        domain: { id: 'dom-1', name: 'a.example', verified_at: null },
      }).service.createOrder('u', 'ws-1', 'dom-1', SCOPE),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('creates a PENDING order at the approved price and returns a Checkout URL, never a paid state', async () => {
    const { service, prisma, createOneTimeCheckout } = build();
    const out = await service.createOrder('u-1', 'ws-1', 'dom-1', SCOPE);
    expect(out).toEqual({
      orderId: 'ord-1',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/x',
    });
    expect(prisma.orders.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: 'PENDING',
        amount_minor: 14900,
        currency: 'GBP',
        product_type: 'ONE_OFF',
        workspace_id: 'ws-1',
        domain_id: 'dom-1',
      }) as unknown,
    });
    expect(createOneTimeCheckout).toHaveBeenCalledWith({
      orderId: 'ord-1',
      workspaceId: 'ws-1',
      customerId: 'cus_1',
      purchaserUserId: 'u-1',
    });
    expect(prisma.service_jobs.upsert).not.toHaveBeenCalled();
  });

  it('works for a workspace with no Protect subscription (no entitlement lookup)', async () => {
    const { service } = build();
    await expect(
      service.createOrder('u-1', 'ws-1', 'dom-1', SCOPE),
    ).resolves.toBeDefined();
  });

  it('refuses a second order while one is paid and unfinished, but resumes an unpaid one', async () => {
    await expect(
      build({ open: { ...ORDER, status: 'PAID' } }).service.createOrder(
        'u',
        'ws-1',
        'dom-1',
        SCOPE,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    const { service, prisma, createOneTimeCheckout, expireCheckoutSession } =
      build({
        open: { ...ORDER, provider_checkout_id: 'cs_old_1' },
      });
    await service.createOrder('u-1', 'ws-1', 'dom-1', SCOPE);
    expect(prisma.orders.create).not.toHaveBeenCalled();
    expect(expireCheckoutSession).toHaveBeenCalledWith({
      sessionId: 'cs_old_1',
    });
    expect(createOneTimeCheckout).toHaveBeenCalledWith({
      orderId: 'ord-1',
      workspaceId: 'ws-1',
      customerId: 'cus_1',
      purchaserUserId: 'u-1',
      attemptKey: 'cs_old_1',
    });
  });

  it('cancels the new order when the provider cannot create a checkout', async () => {
    const { service, prisma } = build({
      providerCreate: jest
        .fn()
        .mockRejectedValue(new ServiceUnavailableException()),
    });
    await expect(
      service.createOrder('u-1', 'ws-1', 'dom-1', SCOPE),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(prisma.orders.update).toHaveBeenCalledWith({
      where: { id: 'ord-1' },
      data: { status: 'CANCELED' },
    });
  });

  it('fails closed before creating any order when payments are not configured', async () => {
    const { service, prisma } = build({
      customerError: new ServiceUnavailableException(),
    });
    await expect(
      service.createOrder('u-1', 'ws-1', 'dom-1', SCOPE),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(prisma.orders.create).not.toHaveBeenCalled();
  });
});

describe('DoneForYouOrdersService.markPaid notifications', () => {
  it('queues one order-received email with a fixed event key so webhook and return path collapse', async () => {
    const { service, jobs } = build();
    await service.markPaid(paid());
    await service.markPaid(paid({ eventId: 'evt_2' }));
    expect(jobs.enqueueStatusEmail).toHaveBeenCalledWith(
      'ord-1',
      'ORDER_RECEIVED',
      'paid',
    );
    for (const call of jobs.enqueueStatusEmail.mock.calls) {
      expect(call).toEqual(['ord-1', 'ORDER_RECEIVED', 'paid']);
    }
  });

  it('sends nothing when the payment is not applied', async () => {
    const { service, jobs } = build();
    await service.markPaid(paid({ paymentStatus: 'unpaid' }));
    await service.markPaid(paid({ workspaceId: 'ws-other' }));
    await service.markPaid(paid({ amountTotal: 1 }));
    expect(jobs.enqueueStatusEmail).not.toHaveBeenCalled();
  });
});

describe('DoneForYouOrdersService.markPaid (verified webhook)', () => {
  it('marks the order PAID once, records the payment and queues a job with the before-scan', async () => {
    const { service, prisma } = build();
    await expect(service.markPaid(paid())).resolves.toEqual({ handled: true });
    expect(prisma.orders.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'ord-1',
        status: { in: ['PENDING', 'FAILED', 'CANCELED'] },
      },
      data: expect.objectContaining({
        status: 'PAID',
        provider_payment_id: 'pi_1',
      }) as unknown,
    });
    expect(prisma.payments.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        order_id: 'ord-1',
        status: 'SUCCEEDED',
        amount_minor: 14900,
        stripe_event_id: 'evt_1',
      }) as unknown,
    });
    expect(prisma.service_jobs.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { order_id: 'ord-1' },
        create: expect.objectContaining({
          status: 'QUEUED',
          before_scan_id: 'scan-before',
          workspace_id: 'ws-1',
        }) as unknown,
      }),
    );
  });

  it('never trusts an unpaid session, a wrong amount/currency, or another workspace', async () => {
    for (const bad of [
      paid({ paymentStatus: 'unpaid' }),
      paid({ amountTotal: 100 }),
      paid({ currency: 'usd' }),
    ]) {
      const { service, prisma } = build();
      const out = await service.markPaid(bad);
      expect(out.handled).toBe(false);
      expect(prisma.orders.updateMany).not.toHaveBeenCalled();
    }
    const { service, prisma } = build();
    const out = await service.markPaid(paid({ workspaceId: 'ws-other' }));
    expect(out.handled).toBe(false);
    expect(prisma.orders.updateMany).not.toHaveBeenCalled();
  });

  it('a replay (order already claimed, same payment) adds no second payment row', async () => {
    const { service, prisma } = build({
      claimed: 0,
      order: { ...ORDER, status: 'PAID', provider_payment_id: 'pi_1' },
    });
    await expect(service.markPaid(paid())).resolves.toEqual({ handled: true });
    expect(prisma.payments.create).not.toHaveBeenCalled();
    expect(prisma.service_jobs.upsert).toHaveBeenCalledTimes(1);
  });

  it('records a second, different payment for an already-paid order for manual refund', async () => {
    const { service, prisma } = build({
      claimed: 0,
      order: { ...ORDER, status: 'PAID', provider_payment_id: 'pi_1' },
    });
    await service.markPaid(paid({ paymentIntentId: 'pi_2', eventId: 'evt_2' }));
    expect(prisma.payments.create).toHaveBeenCalledTimes(1);
  });

  it('audits a confirmed payment, and flags a duplicate payment for refund', async () => {
    const first = build();
    await first.service.markPaid(paid());
    expect(first.prisma.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'done_for_you.payment_confirmed',
        entity_id: 'ord-1',
      }),
    });
    const dup = build({
      claimed: 0,
      order: { ...ORDER, status: 'PAID', provider_payment_id: 'pi_1' },
    });
    await dup.service.markPaid(
      paid({ paymentIntentId: 'pi_2', eventId: 'evt_2' }),
    );
    expect(dup.prisma.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'done_for_you.duplicate_payment',
      }),
    });
  });

  it('a concurrent duplicate that loses the unique race is treated as a replay', async () => {
    const dup = new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: 'x',
    });
    const { service } = build({ txError: dup });
    await expect(service.markPaid(paid())).resolves.toEqual({
      handled: true,
      reason: 'replay',
    });
  });
});

describe('DoneForYouOrdersService other webhook paths', () => {
  it('cancels the order only when the expired session is its current one', async () => {
    const { service, prisma } = build();
    await service.markCheckoutExpired('ord-1', 'cs_old');
    expect(prisma.orders.updateMany).toHaveBeenCalledWith({
      where: { id: 'ord-1', status: 'PENDING', provider_checkout_id: 'cs_old' },
      data: { status: 'CANCELED' },
    });
    expect(
      (await build({ claimed: 0 }).service.markCheckoutExpired('o', 's'))
        .handled,
    ).toBe(false);
  });

  it('a failed payment is recorded as FAILED and the order stays PENDING', async () => {
    const { service, prisma } = build();
    const out = await service.recordPaymentFailure({
      eventId: 'evt_f',
      orderId: 'ord-1',
      workspaceId: 'ws-1',
      amountMinor: 14900,
      currency: 'gbp',
    });
    expect(out.handled).toBe(true);
    expect(prisma.payments.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: 'FAILED',
        currency: 'GBP',
      }) as unknown,
    });
    expect(prisma.orders.updateMany).not.toHaveBeenCalled();
  });

  it('ignores a payment failure for a paid order', async () => {
    const { service, prisma } = build({ order: { ...ORDER, status: 'PAID' } });
    const out = await service.recordPaymentFailure({
      eventId: 'e',
      orderId: 'ord-1',
      workspaceId: 'ws-1',
      amountMinor: 1,
      currency: 'gbp',
    });
    expect(out.handled).toBe(false);
    expect(prisma.payments.create).not.toHaveBeenCalled();
  });
});

describe('DoneForYouOrdersService access', () => {
  it('order detail is scoped by workspace; another workspace gets 404', async () => {
    const { service, prisma } = build({ order: null });
    await expect(service.getOrder('u', 'ws-2', 'ord-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const call = prisma.orders.findFirst.mock.calls[0] as [
      { where: { workspace_id: string } },
    ];
    expect(call[0].where.workspace_id).toBe('ws-2');
  });

  it('only an unpaid order can be cancelled by the customer', async () => {
    const { service } = build({ order: ORDER, claimed: 0 });
    await expect(
      service.cancelPending('u', 'ws-1', 'ord-1'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('ADMIN cannot cancel, resume or edit job details', async () => {
    const { service } = build({ role: 'ADMIN', order: ORDER });
    await expect(
      service.cancelPending('u', 'ws-1', 'ord-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.resumeCheckout('u', 'ws-1', 'ord-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.updateJobDetails('u', 'ws-1', 'ord-1', { dnsHost: 'x' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('DoneForYouOrdersService.confirmCheckout (sync-on-return)', () => {
  const session = (over: Record<string, unknown> = {}) => ({
    id: 'cs_1',
    mode: 'payment',
    payment_status: 'paid',
    amount_total: 14900,
    currency: 'gbp',
    payment_intent: 'pi_1',
    metadata: {
      orderId: 'ord-1',
      workspaceId: 'ws-1',
      product: 'DONE_FOR_YOU',
    },
    ...over,
  });
  const withSession = (s: Record<string, unknown>, extra = {}) => {
    const retrieve = jest.fn().mockResolvedValue(s);
    const built = build({
      order: ORDER,
      stripe: { checkout: { sessions: { retrieve } } },
      ...extra,
    });
    // getOrder needs a fully shaped row; stub it, markPaid is the unit under test here.
    const getOrder = jest
      .spyOn(built.service, 'getOrder')
      .mockResolvedValue({ id: 'ord-1' } as never);
    return { ...built, retrieve, getOrder };
  };

  it('marks the order paid from a paid session read from Stripe', async () => {
    const { service, prisma, retrieve } = withSession(session());
    await expect(
      service.confirmCheckout('u-1', 'ws-1', 'ord-1', 'cs_1'),
    ).resolves.toEqual({ id: 'ord-1' });
    expect(retrieve).toHaveBeenCalledWith('cs_1', {
      expand: ['payment_intent.latest_charge'],
    });
    expect(prisma.orders.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PAID' }) as unknown,
      }),
    );
    expect(prisma.payments.create).toHaveBeenCalledTimes(1);
  });

  it('is idempotent: a repeat call on an already-paid order adds no payment or job', async () => {
    const { service, prisma } = withSession(session(), {
      claimed: 0,
      order: { ...ORDER, status: 'PAID', provider_payment_id: 'pi_1' },
    });
    await service.confirmCheckout('u-1', 'ws-1', 'ord-1', 'cs_1');
    expect(prisma.payments.create).not.toHaveBeenCalled();
  });

  it('does not mark paid when the session is unpaid', async () => {
    const { service, prisma } = withSession(
      session({ payment_status: 'unpaid' }),
    );
    await service.confirmCheckout('u-1', 'ws-1', 'ord-1', 'cs_1');
    expect(prisma.orders.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ['another order', { metadata: { orderId: 'ord-2', workspaceId: 'ws-1' } }],
    [
      'another workspace',
      { metadata: { orderId: 'ord-1', workspaceId: 'ws-other' } },
    ],
    ['a subscription session', { mode: 'subscription' }],
  ])('rejects a session for %s', async (_n, over) => {
    const { service, prisma } = withSession(session(over));
    await expect(
      service.confirmCheckout('u-1', 'ws-1', 'ord-1', 'cs_1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.orders.updateMany).not.toHaveBeenCalled();
  });

  it('is owner-only', async () => {
    const { service, retrieve } = withSession(session(), { role: 'ADMIN' });
    await expect(
      service.confirmCheckout('u-1', 'ws-1', 'ord-1', 'cs_1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(retrieve).not.toHaveBeenCalled();
  });

  it('404s when the order is not in the workspace', async () => {
    const { service, retrieve } = withSession(session(), { order: null });
    await expect(
      service.confirmCheckout('u-1', 'ws-1', 'ord-1', 'cs_1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(retrieve).not.toHaveBeenCalled();
  });
});

describe('DoneForYouOrdersService.listOrders paging', () => {
  it('is workspace-scoped, newest first, and a cursor only asks for older orders', async () => {
    const { service, prisma } = build();
    prisma.orders.findMany = jest.fn().mockResolvedValue([]);
    await service.listOrders('u-1', 'ws-1');
    expect(prisma.orders.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { workspace_id: 'ws-1' },
        orderBy: { created_at: 'desc' },
        take: 100,
      }),
    );
    const before = new Date('2026-12-01T00:00:00Z');
    await service.listOrders('u-1', 'ws-1', before);
    expect(prisma.orders.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { workspace_id: 'ws-1', created_at: { lt: before } },
      }),
    );
  });
});

describe('DoneForYouOrdersService.adminConfirmCheckout', () => {
  const sess = (over: Record<string, unknown> = {}) => ({
    id: 'cs_1',
    mode: 'payment',
    payment_status: 'paid',
    amount_total: 14900,
    currency: 'gbp',
    payment_intent: 'pi_1',
    metadata: {
      orderId: 'ord-1',
      workspaceId: 'ws-1',
      product: 'DONE_FOR_YOU',
    },
    ...over,
  });
  const withStripe = (
    session: unknown,
    order: Record<string, unknown> = {},
  ) => {
    const retrieve = jest.fn().mockResolvedValue(session);
    return {
      retrieve,
      ...build({
        order: { ...ORDER, stripe_session_id: 'cs_1', ...order },
        stripe: { checkout: { sessions: { retrieve } } },
      }),
    };
  };

  it('re-reads the session from Stripe and settles a paid order, audited', async () => {
    const t = withStripe(sess());
    const out = await t.service.adminConfirmCheckout('admin-1', 'ord-1');
    expect(t.retrieve).toHaveBeenCalledWith('cs_1', {
      expand: ['payment_intent.latest_charge'],
    });
    expect(out.confirmed).toBe(true);
    expect(t.prisma.service_jobs.upsert).toHaveBeenCalledTimes(1);
    expect(t.prisma.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'done_for_you.admin_confirm_checkout',
        actor_user_id: 'admin-1',
      }),
    });
  });

  it('never marks an unpaid session as paid', async () => {
    const t = withStripe(sess({ payment_status: 'unpaid' }));
    const out = await t.service.adminConfirmCheckout('admin-1', 'ord-1');
    expect(out.confirmed).toBe(false);
    expect(t.prisma.service_jobs.upsert).not.toHaveBeenCalled();
  });

  it('refuses a session that belongs to another order, and orders that are not pending', async () => {
    const other = withStripe(
      sess({
        metadata: {
          orderId: 'ord-2',
          workspaceId: 'ws-1',
          product: 'DONE_FOR_YOU',
        },
      }),
    );
    await expect(
      other.service.adminConfirmCheckout('admin-1', 'ord-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const paid = withStripe(sess(), { status: 'PAID' });
    await expect(
      paid.service.adminConfirmCheckout('admin-1', 'ord-1'),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('DoneForYouOrdersService payment safety', () => {
  const stripeWith = (retrieve: jest.Mock, expire = jest.fn()) => ({
    checkout: { sessions: { retrieve, expire } },
  });
  const paidSession = (over: Record<string, unknown> = {}) => ({
    id: 'cs_old_1',
    mode: 'payment',
    status: 'complete',
    payment_status: 'paid',
    amount_total: 14900,
    currency: 'gbp',
    payment_intent: 'pi_1',
    metadata: {
      orderId: 'ord-1',
      workspaceId: 'ws-1',
      product: 'DONE_FOR_YOU',
    },
    ...over,
  });

  it('a paid session with the wrong amount is audited and surfaced, not silently dropped', async () => {
    const retrieve = jest
      .fn()
      .mockResolvedValue(paidSession({ amount_total: 9900 }));
    const { service, prisma } = build({
      order: ORDER,
      stripe: stripeWith(retrieve),
    });
    await expect(
      service.confirmCheckout('u-1', 'ws-1', 'ord-1', 'cs_old_1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.orders.updateMany).not.toHaveBeenCalled();
    expect(prisma.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'done_for_you.payment_mismatch',
        entity_id: 'ord-1',
      }) as unknown,
    });
  });

  it('records a payment mismatch only once per order', async () => {
    const { service, prisma } = build();
    prisma.audit_logs.findFirst.mockResolvedValue({ id: 'a1' });
    await service.markPaid(paid({ amountTotal: 100 }));
    expect(prisma.audit_logs.create).not.toHaveBeenCalled();
  });

  it('a retry settles the order instead of opening a second session when the old one was paid', async () => {
    const retrieve = jest.fn().mockResolvedValue(paidSession());
    const { service, createOneTimeCheckout, prisma } = build({
      order: { ...ORDER, provider_checkout_id: 'cs_old_1' },
      stripe: stripeWith(retrieve),
    });
    await expect(
      service.resumeCheckout('u-1', 'ws-1', 'ord-1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(createOneTimeCheckout).not.toHaveBeenCalled();
    expect(prisma.orders.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PAID' }) as unknown,
      }),
    );
  });

  it('a retry is refused when the old open session cannot be expired', async () => {
    const retrieve = jest
      .fn()
      .mockResolvedValue(
        paidSession({ status: 'open', payment_status: 'unpaid' }),
      );
    const expire = jest.fn().mockRejectedValue(new Error('network'));
    const { service, createOneTimeCheckout } = build({
      order: { ...ORDER, provider_checkout_id: 'cs_old_1' },
      stripe: stripeWith(retrieve, expire),
    });
    await expect(
      service.resumeCheckout('u-1', 'ws-1', 'ord-1'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(createOneTimeCheckout).not.toHaveBeenCalled();
  });

  it('a retry expires the old open session, then creates the new one', async () => {
    const retrieve = jest
      .fn()
      .mockResolvedValue(
        paidSession({ status: 'open', payment_status: 'unpaid' }),
      );
    const expire = jest.fn().mockResolvedValue({});
    const { service, createOneTimeCheckout } = build({
      order: { ...ORDER, provider_checkout_id: 'cs_old_1' },
      stripe: stripeWith(retrieve, expire),
    });
    await service.resumeCheckout('u-1', 'ws-1', 'ord-1');
    expect(expire).toHaveBeenCalledWith('cs_old_1');
    expect(createOneTimeCheckout).toHaveBeenCalledTimes(1);
  });

  it('restarts the stale-job wait clock when the customer updates details while we wait on them', async () => {
    const { service, prisma, jobs } = build({
      order: {
        ...ORDER,
        status: 'PAID',
        created_at: new Date(),
        paid_at: new Date(),
        metadata: {},
        payments: [],
        service_jobs: {
          status: 'AWAITING_CUSTOMER',
          started_at: new Date(),
          completed_at: null,
          dns_host: null,
          customer_notes: null,
          scans_service_jobs_before_scan_idToscans: null,
          scans_service_jobs_after_scan_idToscans: null,
          fix_plans: null,
        },
      },
    });
    prisma.service_jobs.findUnique.mockResolvedValue({
      id: 'job-1',
      status: 'AWAITING_CUSTOMER',
    });
    await service.updateJobDetails('u-1', 'ws-1', 'ord-1', { dnsHost: 'x' });
    expect(jobs.recordWaiting).toHaveBeenCalledWith(
      'ord-1',
      'AWAITING_CUSTOMER',
      expect.any(Date),
    );
  });

  it('explains why hand-over details are locked on a completed job', async () => {
    const { service, prisma } = build({ order: ORDER });
    prisma.service_jobs.findUnique.mockResolvedValue({
      id: 'job-1',
      status: 'DONE',
    });
    await expect(
      service.updateJobDetails('u-1', 'ws-1', 'ord-1', { dnsHost: 'x' }),
    ).rejects.toThrow('completed');
  });

  describe('approveAgreedFixes', () => {
    it('records approval snapshot when OWNER approves recorded agreedFixes', async () => {
      const agreedFixes = ['Publish SPF record', 'Set DMARC to p=none'];
      const orderWithFixes = {
        ...ORDER,
        status: 'PAID',
        created_at: new Date(),
        paid_at: new Date(),
        metadata: { agreedFixes },
        payments: [],
        service_jobs: {
          status: 'IN_PROGRESS',
          started_at: new Date(),
          completed_at: null,
          dns_host: null,
          customer_notes: null,
          scans_service_jobs_before_scan_idToscans: null,
          scans_service_jobs_after_scan_idToscans: null,
          fix_plans: null,
        },
      };
      const { service, metadataWriter, prisma } = build({
        order: orderWithFixes,
      });
      await service.approveAgreedFixes('u-1', 'ws-1', 'ord-1', {
        ip: '203.0.113.9',
        userAgent: 'jest',
      });
      expect(prisma.audit_logs.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'done_for_you.fixes_approved',
          actor_user_id: 'u-1',
          actor_ip_hash: expect.any(String),
        }),
      });
      expect(metadataWriter.setKey).toHaveBeenCalledWith(
        'ord-1',
        'fixesApproval',
        expect.objectContaining({
          approvedByUserId: 'u-1',
          fixesSnapshot: agreedFixes,
          approvedAt: expect.any(String),
        }),
      );
    });

    it('is idempotent when already approved for the same agreedFixes', async () => {
      const agreedFixes = ['Publish SPF record'];
      const orderAlreadyApproved = {
        ...ORDER,
        status: 'PAID',
        created_at: new Date(),
        paid_at: new Date(),
        metadata: {
          agreedFixes,
          fixesApproval: {
            approvedAt: '2026-12-18T10:00:00.000Z',
            approvedByUserId: 'u-1',
            fixesSnapshot: agreedFixes,
          },
        },
        payments: [],
        service_jobs: {
          status: 'IN_PROGRESS',
          started_at: new Date(),
          completed_at: null,
          dns_host: null,
          customer_notes: null,
          scans_service_jobs_before_scan_idToscans: null,
          scans_service_jobs_after_scan_idToscans: null,
          fix_plans: null,
        },
      };
      const { service, metadataWriter } = build({
        order: orderAlreadyApproved,
      });
      const res = await service.approveAgreedFixes('u-1', 'ws-1', 'ord-1');
      expect(metadataWriter.setKey).not.toHaveBeenCalled();
      expect(res.agreedFixesApproval).toEqual({
        approvedAt: '2026-12-18T10:00:00.000Z',
        approvedByUserId: 'u-1',
      });
    });

    it('re-approves when agreedFixes changed since prior approval', async () => {
      const newFixes = ['Publish SPF record', 'Rotate DKIM selector'];
      const orderWithChangedFixes = {
        ...ORDER,
        status: 'PAID',
        created_at: new Date(),
        paid_at: new Date(),
        metadata: {
          agreedFixes: newFixes,
          fixesApproval: {
            approvedAt: '2026-12-18T10:00:00.000Z',
            approvedByUserId: 'u-1',
            fixesSnapshot: ['Publish SPF record'],
          },
        },
        payments: [],
        service_jobs: {
          status: 'IN_PROGRESS',
          started_at: new Date(),
          completed_at: null,
          dns_host: null,
          customer_notes: null,
          scans_service_jobs_before_scan_idToscans: null,
          scans_service_jobs_after_scan_idToscans: null,
          fix_plans: null,
        },
      };
      const { service, metadataWriter } = build({
        order: orderWithChangedFixes,
      });
      await service.approveAgreedFixes('u-1', 'ws-1', 'ord-1');
      expect(metadataWriter.setKey).toHaveBeenCalledWith(
        'ord-1',
        'fixesApproval',
        expect.objectContaining({
          fixesSnapshot: newFixes,
        }),
      );
    });

    it('rejects when no agreedFixes are recorded yet', async () => {
      const { service } = build({
        order: { ...ORDER, status: 'PAID', metadata: {} },
      });
      await expect(
        service.approveAgreedFixes('u-1', 'ws-1', 'ord-1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects when job is already completed or cancelled', async () => {
      const { service, prisma } = build({
        order: { ...ORDER, status: 'PAID', metadata: { agreedFixes: ['SPF'] } },
      });
      prisma.service_jobs.findUnique.mockResolvedValue({
        id: 'job-1',
        status: 'DONE',
      });
      await expect(
        service.approveAgreedFixes('u-1', 'ws-1', 'ord-1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects non-OWNER callers', async () => {
      const { service } = build({ role: 'ADMIN' });
      await expect(
        service.approveAgreedFixes('u-1', 'ws-1', 'ord-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});
