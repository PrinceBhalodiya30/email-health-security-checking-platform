import { Logger, ServiceUnavailableException } from '@nestjs/common';
import Stripe from 'stripe';
import { mapStripeSubscription } from '../infrastructure/stripe/stripe-mapping';
import { SubscriptionsService } from './subscriptions.service';

export interface SubscriptionSyncOutcome {
  handled: boolean;
  reason?: string;
}

const logger = new Logger('StripeSubscriptionSync');

/**
 * Re-reads the subscription from Stripe and applies its CURRENT state through the idempotent
 * SubscriptionsService.applyProviderState. Shared by the webhook handler and the
 * sync-on-return checkout confirmation so both converge on exactly the same result.
 */
export async function syncStripeSubscription(
  stripe: Stripe | null,
  subscriptions: SubscriptionsService,
  subscriptionId: string,
  options: { pastDueSinceHint?: Date | null } = {},
): Promise<SubscriptionSyncOutcome> {
  if (!stripe) {
    throw new ServiceUnavailableException('Stripe is not configured.');
  }
  // Serialised per provider subscription: fetch + apply happen under one advisory lock, so a slow
  // webhook cannot overwrite the newer state a concurrent sync (e.g. checkout confirmation) wrote.
  return subscriptions.withProviderSubscriptionLock(subscriptionId, () =>
    syncLocked(stripe, subscriptions, subscriptionId, options),
  );
}

async function syncLocked(
  stripe: Stripe,
  subscriptions: SubscriptionsService,
  subscriptionId: string,
  options: { pastDueSinceHint?: Date | null },
): Promise<SubscriptionSyncOutcome> {
  const remote = await stripe.subscriptions.retrieve(subscriptionId);
  const mapped = mapStripeSubscription(remote, {
    expectedPriceId: subscriptions.expectedProtectPriceId(),
  });
  if (!mapped.workspaceId) {
    // Not created by this application (no workspace metadata): never guess.
    logger.warn(
      `Ignoring Stripe subscription ${subscriptionId}: no workspace metadata`,
    );
    return { handled: false, reason: 'no workspace metadata' };
  }
  const applied = await subscriptions.applyProviderState({
    workspaceId: mapped.workspaceId,
    provider: 'STRIPE',
    providerSubscriptionId: mapped.providerSubscriptionId,
    providerCustomerId: mapped.providerCustomerId,
    providerPriceId: mapped.providerPriceId,
    status: mapped.status,
    quantity: mapped.quantity,
    currentPeriodStart: mapped.currentPeriodStart,
    currentPeriodEnd: mapped.currentPeriodEnd,
    cancelAtPeriodEnd: mapped.cancelAtPeriodEnd,
    canceledAt: mapped.canceledAt,
    pastDueSinceHint: options.pastDueSinceHint ?? null,
    purchaserUserId: mapped.purchaserUserId ?? undefined,
  });
  if ('duplicateCanceled' in applied) {
    return { handled: true, reason: 'duplicate subscription canceled' };
  }
  await subscriptions.autoActivateChosenDomains(applied.subscriptionId);
  // An extra paid slot the owner selected a domain for: switch that exact domain on (idempotent).
  await subscriptions.fulfilActivationIntents(applied.subscriptionId);
  return { handled: true };
}
