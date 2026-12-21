import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StripeWebhookService } from '../../billing/application/stripe-webhook.service';
import { AdminBillingService } from './admin-billing.service';

describe('AdminBillingService', () => {
  const build = () => {
    const prisma = {
      subscriptions: {
        groupBy: jest.fn().mockResolvedValue([
          {
            status: 'ACTIVE',
            _count: { _all: 3 },
            _sum: { domain_count: 7 },
          },
        ]),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 's1',
            status: 'PAST_DUE',
            domain_count: 2,
            unit_amount_minor: 900,
            currency: 'GBP',
            current_period_end: null,
            cancel_at_period_end: false,
            canceled_at: null,
            created_at: new Date(0),
            workspaces: { id: 'w1', name: 'Shop' },
            users: { email: 'o@example.com' },
          },
        ]),
        count: jest.fn().mockResolvedValue(1),
      },
      payments: {
        groupBy: jest.fn().mockResolvedValue([
          {
            status: 'SUCCEEDED',
            currency: 'GBP',
            _count: { _all: 2 },
            _sum: { amount_minor: 1800 },
          },
        ]),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'p1',
            status: 'SUCCEEDED',
            amount_minor: 14900,
            currency: 'GBP',
            method: 'card',
            created_at: new Date(0),
            subscription_id: null,
            order_id: 'o1',
            subscriptions: null,
            orders: { customer_email: 'c@example.com' },
            receipt_url: 'https://secret',
          },
        ]),
        count: jest.fn().mockResolvedValue(1),
      },
      orders: {
        groupBy: jest.fn().mockResolvedValue([]),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    return {
      prisma,
      service: new AdminBillingService(
        prisma as unknown as PrismaService,
        { replayStoredEvent: jest.fn() } as unknown as StripeWebhookService,
      ),
    };
  };

  it('summarises subscriptions, orders and payments', async () => {
    const { service } = build();
    const o = await service.overview();
    expect(o.subscriptions).toEqual([
      { status: 'ACTIVE', count: 3, protectedDomains: 7 },
    ]);
    expect(o.payments[0]).toMatchObject({ totalMinor: 1800, currency: 'GBP' });
  });

  it('maps subscriptions and applies status/search filters with paging', async () => {
    const { service, prisma } = build();
    const r = await service.listSubscriptions(2, 10, 'PAST_DUE', ' shop ');
    const args = (
      prisma.subscriptions.findMany.mock.calls as unknown[][]
    )[0][0] as {
      skip: number;
      take: number;
      where: { status: string; OR: unknown[] };
    };
    expect(args.skip).toBe(10);
    expect(args.take).toBe(10);
    expect(args.where.status).toBe('PAST_DUE');
    expect(args.where.OR).toHaveLength(2);
    expect(r.items[0]).toMatchObject({
      workspaceName: 'Shop',
      ownerEmail: 'o@example.com',
      quantity: 2,
    });
  });

  it('never returns receipt URLs or provider identifiers for payments', async () => {
    const { service } = build();
    const r = await service.listPayments(1, 20);
    expect(r.items[0].kind).toBe('DONE_FOR_YOU');
    expect(JSON.stringify(r)).not.toContain('secret');
    expect(JSON.stringify(r)).not.toContain('receipt');
  });
});
