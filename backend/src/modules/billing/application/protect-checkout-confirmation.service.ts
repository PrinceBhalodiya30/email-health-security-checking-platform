import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import Stripe from 'stripe';
import { STRIPE_CLIENT } from '../infrastructure/stripe/stripe.constants';
import { EntitlementsService } from './entitlements.service';
import { syncStripeSubscription } from './stripe-subscription-sync';
import { SubscriptionsService } from './subscriptions.service';

/**
 * Sync-on-return for Protect checkout. The browser only supplies a Checkout Session id; every
 * fact (mode, workspace, payment state, subscription) is read from Stripe. Activation then goes
 * through the same idempotent sync as the webhook, so the webhook stays the background source of
 * truth and a repeat call (or a racing webhook) converges on the same state.
 */
@Injectable()
export class ProtectCheckoutConfirmationService {
  constructor(
    private readonly entitlements: EntitlementsService,
    private readonly subscriptions: SubscriptionsService,
    @Inject(STRIPE_CLIENT) private readonly stripe: Stripe | null,
  ) {}

  async confirm(userId: string, workspaceId: string, sessionId: string) {
    await this.entitlements.assertWorkspaceBillingPermission(
      userId,
      workspaceId,
    );
    if (!this.stripe) {
      throw new ServiceUnavailableException('Stripe is not configured.');
    }
    let session: Stripe.Checkout.Session;
    try {
      session = await this.stripe.checkout.sessions.retrieve(sessionId);
    } catch (error) {
      if (error instanceof Stripe.errors.StripeInvalidRequestError) {
        throw new BadRequestException('Unknown checkout session.');
      }
      throw error;
    }
    const sessionWorkspace =
      session.metadata?.workspaceId ?? session.client_reference_id;
    if (session.mode !== 'subscription' || sessionWorkspace !== workspaceId) {
      throw new ForbiddenException(
        'This checkout session does not belong to this workspace.',
      );
    }
    const subscriptionId =
      typeof session.subscription === 'string'
        ? session.subscription
        : (session.subscription?.id ?? null);
    const completed =
      session.payment_status === 'paid' || session.status === 'complete';
    if (completed && subscriptionId) {
      try {
        await syncStripeSubscription(
          this.stripe,
          this.subscriptions,
          subscriptionId,
        );
      } catch (error) {
        // Lost a first-row creation race against the webhook (unique index). The winner has
        // written the same Stripe-derived state, so report current entitlements instead of a 500.
        if (!isUniqueViolation(error)) throw error;
      }
    }
    // Not paid yet: nothing is activated; the caller keeps polling / the webhook will land.
    return this.entitlements.getWorkspaceEntitlements(workspaceId);
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}
