import type Stripe from 'stripe';
import type { SubscriptionStatus } from '../../domain/entitlements';

const STATUS_MAP: Record<Stripe.Subscription.Status, SubscriptionStatus> = {
  incomplete: 'INCOMPLETE',
  incomplete_expired: 'INCOMPLETE_EXPIRED',
  trialing: 'TRIALING',
  active: 'ACTIVE',
  past_due: 'PAST_DUE',
  unpaid: 'UNPAID',
  paused: 'PAUSED',
  canceled: 'CANCELED',
};

/** Unknown future statuses fail closed (no recurring access). */
export function mapStripeStatus(status: string): SubscriptionStatus {
  return STATUS_MAP[status] ?? 'UNPAID';
}

const toDate = (unixSeconds: number | null | undefined): Date | null =>
  typeof unixSeconds === 'number' ? new Date(unixSeconds * 1000) : null;

export interface MappedStripeSubscription {
  providerSubscriptionId: string;
  providerCustomerId: string | null;
  providerPriceId: string | null;
  status: SubscriptionStatus;
  quantity: number;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: Date | null;
  workspaceId: string | null;
  purchaserUserId: string | null;
}

/**
 * Pure mapping from a Stripe subscription to our provider-neutral state. The period lives on the
 * subscription item in current API versions and on the subscription in older ones; both are read.
 */
export function mapStripeSubscription(
  sub: Stripe.Subscription,
): MappedStripeSubscription {
  const item = sub.items?.data?.[0];
  const legacy = sub as unknown as {
    current_period_start?: number;
    current_period_end?: number;
  };
  const customer =
    typeof sub.customer === 'string'
      ? sub.customer
      : (sub.customer?.id ?? null);
  return {
    providerSubscriptionId: sub.id,
    providerCustomerId: customer,
    providerPriceId: item?.price?.id ?? null,
    status: mapStripeStatus(sub.status),
    quantity: item?.quantity ?? 0,
    currentPeriodStart: toDate(
      item?.current_period_start ?? legacy.current_period_start,
    ),
    currentPeriodEnd: toDate(
      item?.current_period_end ?? legacy.current_period_end,
    ),
    cancelAtPeriodEnd: sub.cancel_at_period_end === true,
    canceledAt: toDate(sub.canceled_at),
    workspaceId: sub.metadata?.workspaceId ?? null,
    purchaserUserId: sub.metadata?.purchaserUserId ?? null,
  };
}
