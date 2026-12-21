import type Stripe from 'stripe';
import {
  mapStripeStatus,
  mapStripeSubscription,
  UnexpectedSubscriptionShapeError,
} from './stripe-mapping';

const sub = (over: Record<string, unknown> = {}): Stripe.Subscription =>
  ({
    id: 'sub_1',
    status: 'active',
    customer: 'cus_1',
    cancel_at_period_end: false,
    canceled_at: null,
    metadata: { workspaceId: 'ws-1', purchaserUserId: 'u-1' },
    items: {
      data: [
        {
          id: 'si_1',
          quantity: 3,
          price: { id: 'price_1' },
          current_period_start: 1_800_000_000,
          current_period_end: 1_802_592_000,
        },
      ],
    },
    ...over,
  }) as unknown as Stripe.Subscription;

describe('stripe mapping', () => {
  it('maps every known status and fails closed on unknown ones', () => {
    expect(mapStripeStatus('active')).toBe('ACTIVE');
    expect(mapStripeStatus('past_due')).toBe('PAST_DUE');
    expect(mapStripeStatus('canceled')).toBe('CANCELED');
    expect(mapStripeStatus('incomplete')).toBe('INCOMPLETE');
    expect(mapStripeStatus('something_new')).toBe('UNPAID');
  });

  it('maps quantity, price, period and metadata', () => {
    const m = mapStripeSubscription(sub());
    expect(m).toMatchObject({
      providerSubscriptionId: 'sub_1',
      providerCustomerId: 'cus_1',
      providerPriceId: 'price_1',
      status: 'ACTIVE',
      quantity: 3,
      workspaceId: 'ws-1',
      purchaserUserId: 'u-1',
      cancelAtPeriodEnd: false,
    });
    expect(m.currentPeriodEnd?.toISOString()).toBe(
      new Date(1_802_592_000 * 1000).toISOString(),
    );
  });

  it('reads the period from the subscription for older API versions', () => {
    const s = sub({ current_period_end: 1_900_000_000 });
    (s.items.data[0] as unknown as Record<string, unknown>).current_period_end =
      undefined;
    expect(mapStripeSubscription(s).currentPeriodEnd?.getTime()).toBe(
      1_900_000_000 * 1000,
    );
  });

  it('handles an expanded customer object and missing metadata', () => {
    const m = mapStripeSubscription(
      sub({
        customer: { id: 'cus_9' },
        metadata: {},
        cancel_at_period_end: true,
      }),
    );
    expect(m.providerCustomerId).toBe('cus_9');
    expect(m.workspaceId).toBeNull();
    expect(m.cancelAtPeriodEnd).toBe(true);
  });

  it('rejects a subscription without exactly one item (unit test, mocked Stripe object)', () => {
    const two = sub();
    two.items.data.push(two.items.data[0]);
    expect(() => mapStripeSubscription(two)).toThrow(
      UnexpectedSubscriptionShapeError,
    );
    expect(() => mapStripeSubscription(sub({ items: { data: [] } }))).toThrow(
      UnexpectedSubscriptionShapeError,
    );
  });

  it('rejects an item that is not the configured Protect price, accepts the right one', () => {
    expect(() =>
      mapStripeSubscription(sub(), { expectedPriceId: 'price_other' }),
    ).toThrow(UnexpectedSubscriptionShapeError);
    expect(
      mapStripeSubscription(sub(), { expectedPriceId: 'price_1' }).quantity,
    ).toBe(3);
  });

  it('maps cancel_at and treats it as a scheduled cancellation', () => {
    const m = mapStripeSubscription(sub({ cancel_at: 1_805_000_000 }));
    expect(m.cancelAt?.getTime()).toBe(1_805_000_000 * 1000);
    expect(m.cancelAtPeriodEnd).toBe(true);
    expect(mapStripeSubscription(sub()).cancelAt).toBeNull();
  });
});
