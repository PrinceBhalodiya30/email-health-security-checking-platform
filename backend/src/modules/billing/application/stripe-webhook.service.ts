import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import Stripe from 'stripe';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  STRIPE_CONFIG,
  StripeConfig,
} from '../infrastructure/stripe/stripe-config';
import { STRIPE_CLIENT } from '../infrastructure/stripe/stripe.constants';
import { mapStripeSubscription } from '../infrastructure/stripe/stripe-mapping';
import { DoneForYouOrdersService } from '../../done-for-you/application/done-for-you-orders.service';
import { SubscriptionsService } from './subscriptions.service';

export interface WebhookOutcome {
  handled: boolean;
  reason?: string;
}

/**
 * Stripe webhook processing for Protect subscriptions.
 *
 * Trust model: the signature proves the event came from Stripe, but event ORDER and delivery
 * count are not guaranteed. So the handler never applies the (possibly stale) event payload;
 * it re-reads the subscription from Stripe and applies that current state through the
 * idempotent SubscriptionsService.applyProviderState. Replays and reordering converge on the same
 * result. Payment rows are deduplicated by the Stripe event id (unique column).
 * Never trust a checkout redirect: access follows the webhook-confirmed state only.
 */
@Injectable()
export class StripeWebhookService {
  private readonly logger = new Logger(StripeWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: SubscriptionsService,
    @Inject(STRIPE_CONFIG) private readonly stripeConfig: StripeConfig | null,
    @Inject(STRIPE_CLIENT) private readonly stripe: Stripe | null,
    private readonly doneForYou: DoneForYouOrdersService,
  ) {}

  /** Verifies the Stripe signature over the exact raw body. Throws 400 on any mismatch. */
  verify(rawBody: unknown, signature: string | undefined): Stripe.Event {
    const secret = this.stripeConfig?.webhookSecret;
    if (!this.stripe || !secret) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        error: 'Service Unavailable',
        message: 'Stripe webhooks are not configured.',
        code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
      });
    }
    if (!signature || !Buffer.isBuffer(rawBody)) {
      throw new BadRequestException('Invalid webhook request.');
    }
    try {
      return this.stripe.webhooks.constructEvent(rawBody, signature, secret);
    } catch {
      // Generic message: do not reveal why verification failed.
      throw new BadRequestException('Invalid webhook signature.');
    }
  }

  /**
   * Entry point for verified events. The event id is stored first (billing_webhook_events, unique
   * per provider+event id), so a duplicate delivery of an already-processed event is acknowledged
   * without touching financial records, while an event whose earlier attempt failed is retried.
   * Handlers are idempotent on their own, which also covers two simultaneous deliveries.
   */
  async process(event: Stripe.Event): Promise<WebhookOutcome> {
    let recordId: string;
    try {
      const created = await this.prisma.billing_webhook_events.create({
        data: {
          provider: 'STRIPE',
          provider_event_id: event.id,
          type: event.type,
          payload: event as unknown as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
      recordId = created.id;
    } catch (error) {
      if (!(
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )) {
        throw error;
      }
      const existing = await this.prisma.billing_webhook_events.findUnique({
        where: {
          provider_provider_event_id: {
            provider: 'STRIPE',
            provider_event_id: event.id,
          },
        },
        select: { id: true, processed_at: true },
      });
      if (!existing) throw error;
      if (existing.processed_at) {
        return { handled: true, reason: 'duplicate event' };
      }
      recordId = existing.id;
    }
    try {
      const outcome = await this.handle(event);
      await this.prisma.billing_webhook_events.update({
        where: { id: recordId },
        data: { processed_at: new Date(), error: null },
      });
      return outcome;
    } catch (error) {
      await this.prisma.billing_webhook_events
        .update({
          where: { id: recordId },
          data: {
            error: (error instanceof Error ? error.message : 'unknown').slice(
              0,
              500,
            ),
          },
        })
        .catch(() => undefined);
      throw error; // 500 => Stripe retries
    }
  }

  async handle(event: Stripe.Event): Promise<WebhookOutcome> {
    switch (event.type) {
      case 'charge.refunded': {
        const charge = event.data.object;
        return this.syncChargeRefunds(charge.id);
      }
      case 'refund.updated': {
        const refund = event.data.object;
        const chargeId =
          typeof refund.charge === 'string' ? refund.charge : refund.charge?.id;
        if (!chargeId)
          return { handled: false, reason: 'refund without charge' };
        return this.syncChargeRefunds(chargeId);
      }
      case 'checkout.session.completed': {
        const session = event.data.object;
        if (session.mode === 'payment') {
          return this.handlePaymentCheckout(event, session.id);
        }
        if (session.mode !== 'subscription' || !session.subscription) {
          return { handled: false, reason: 'not a subscription checkout' };
        }
        const id =
          typeof session.subscription === 'string'
            ? session.subscription
            : session.subscription.id;
        return this.syncSubscription(id);
      }
      case 'checkout.session.expired': {
        const session = event.data.object;
        const orderId = session.metadata?.orderId;
        if (session.mode !== 'payment' || !orderId) {
          return { handled: false, reason: 'not a one-time checkout' };
        }
        return this.doneForYou.markCheckoutExpired(orderId, session.id);
      }
      case 'payment_intent.payment_failed': {
        const intent = event.data.object;
        const { orderId, workspaceId } = intent.metadata ?? {};
        if (!orderId || !workspaceId) {
          return { handled: false, reason: 'not a Done for You payment' };
        }
        return this.doneForYou.recordPaymentFailure({
          eventId: event.id,
          orderId,
          workspaceId,
          amountMinor: intent.amount,
          currency: intent.currency,
        });
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        return this.syncSubscription(event.data.object.id);
      case 'invoice.paid':
      case 'invoice.payment_failed': {
        const invoice = event.data.object;
        const subId = this.invoiceSubscriptionId(invoice);
        if (!subId)
          return { handled: false, reason: 'invoice without subscription' };
        const outcome = await this.syncSubscription(subId);
        if (outcome.handled) {
          await this.recordInvoicePayment(event, invoice, subId);
        }
        return outcome;
      }
      default:
        return { handled: false, reason: 'event type not used' };
    }
  }

  /**
   * One-time Done for You payment. The session is re-read from Stripe (not the event payload) and
   * must be paid; the order is matched by the metadata this application wrote at checkout.
   */
  private async handlePaymentCheckout(
    event: Stripe.Event,
    sessionId: string,
  ): Promise<WebhookOutcome> {
    if (!this.stripe) {
      throw new ServiceUnavailableException('Stripe is not configured.');
    }
    const session = await this.stripe.checkout.sessions.retrieve(sessionId, {
      expand: ['payment_intent.latest_charge'],
    });
    const { orderId, workspaceId, product } = session.metadata ?? {};
    if (!orderId || !workspaceId || product !== 'DONE_FOR_YOU') {
      return { handled: false, reason: 'not a Done for You checkout' };
    }
    const intent =
      session.payment_intent && typeof session.payment_intent !== 'string'
        ? session.payment_intent
        : null;
    const charge =
      intent?.latest_charge && typeof intent.latest_charge !== 'string'
        ? intent.latest_charge
        : null;
    return this.doneForYou.markPaid({
      eventId: event.id,
      sessionId: session.id,
      orderId,
      workspaceId,
      paymentIntentId:
        intent?.id ??
        (typeof session.payment_intent === 'string'
          ? session.payment_intent
          : null),
      paymentStatus: session.payment_status,
      amountTotal: session.amount_total,
      currency: session.currency,
      receiptUrl: charge?.receipt_url ?? null,
    });
  }

  /**
   * Refund status follows Stripe's current state for the charge (never the possibly stale event).
   * Each succeeded refund becomes one ledger row (method 'refund', REFUNDED, keyed 'refund:<id>');
   * the original payment row is never rewritten, so history is preserved. Failed/canceled refunds
   * moved no money and are not recorded. The refund target is the Done for You order (by payment
   * intent) or else the workspace subscription (by customer). No refund policy is applied here.
   */
  private async syncChargeRefunds(chargeId: string): Promise<WebhookOutcome> {
    if (!this.stripe) {
      throw new ServiceUnavailableException('Stripe is not configured.');
    }
    const charge = await this.stripe.charges.retrieve(chargeId, {
      expand: ['invoice'],
    });
    const paymentIntent =
      typeof charge.payment_intent === 'string'
        ? charge.payment_intent
        : (charge.payment_intent?.id ?? null);
    const customer =
      typeof charge.customer === 'string'
        ? charge.customer
        : (charge.customer?.id ?? null);
    const rawInvoice = (
      charge as unknown as { invoice?: string | Stripe.Invoice | null }
    ).invoice;
    let invoiceSubId: string | null = null;
    if (rawInvoice && typeof rawInvoice !== 'string') {
      invoiceSubId = this.invoiceSubscriptionId(rawInvoice);
    } else if (typeof rawInvoice === 'string' && this.stripe.invoices) {
      const inv = await this.stripe.invoices.retrieve(rawInvoice);
      invoiceSubId = this.invoiceSubscriptionId(inv);
    }

    const order = paymentIntent
      ? await this.prisma.orders.findFirst({
          where: {
            OR: [
              { provider_payment_id: paymentIntent },
              { stripe_payment_intent_id: paymentIntent },
            ],
          },
          select: { id: true },
        })
      : null;
    let subscription: { id: string } | null = null;
    if (!order && invoiceSubId) {
      subscription = await this.prisma.subscriptions.findFirst({
        where: { provider: 'STRIPE', provider_subscription_id: invoiceSubId },
        select: { id: true },
      });
    }
    if (!order && !subscription && customer) {
      subscription = await this.prisma.subscriptions.findFirst({
        where: { provider: 'STRIPE', provider_customer_id: customer },
        orderBy: { created_at: 'desc' },
        select: { id: true },
      });
    }
    if (!order && !subscription) {
      return { handled: false, reason: 'refund for unknown payment' };
    }

    const refunds = await this.stripe.refunds.list({
      charge: chargeId,
      limit: 100,
    });
    for (const refund of refunds.data) {
      if (refund.status !== 'succeeded') continue;
      try {
        await this.prisma.payments.create({
          data: {
            order_id: order?.id ?? null,
            subscription_id: subscription?.id ?? null,
            stripe_event_id: `refund:${refund.id}`,
            provider: 'STRIPE',
            provider_event_id: refund.id,
            amount_minor: refund.amount,
            currency: refund.currency.toUpperCase(),
            status: 'REFUNDED',
            method: 'refund',
          },
        });
      } catch (error) {
        if (!(
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        )) {
          throw error;
        }
      }
    }

    if (order && charge.amount_refunded > 0) {
      const fullyRefunded = charge.amount_refunded >= charge.amount;
      await this.prisma.orders.update({
        where: { id: order.id },
        data: {
          status: fullyRefunded ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
        },
      });
      if (fullyRefunded) {
        await this.prisma.service_jobs.updateMany({
          where: {
            order_id: order.id,
            status: { notIn: ['DONE', 'CANCELED'] },
          },
          data: { status: 'CANCELED' },
        });
      }
    }
    return { handled: true };
  }

  private invoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
    const parent = invoice.parent?.subscription_details?.subscription;
    if (parent) return typeof parent === 'string' ? parent : parent.id;
    const legacy = (
      invoice as unknown as { subscription?: string | { id: string } | null }
    ).subscription;
    if (legacy) return typeof legacy === 'string' ? legacy : legacy.id;
    return null;
  }

  private async syncSubscription(
    subscriptionId: string,
  ): Promise<WebhookOutcome> {
    if (!this.stripe) {
      throw new ServiceUnavailableException('Stripe is not configured.');
    }
    // Current state from Stripe, not the event payload (ordering safety).
    const remote = await this.stripe.subscriptions.retrieve(subscriptionId);
    const mapped = mapStripeSubscription(remote);
    if (!mapped.workspaceId) {
      // Not created by this application (no workspace metadata): never guess.
      this.logger.warn(
        `Ignoring Stripe subscription ${subscriptionId}: no workspace metadata`,
      );
      return { handled: false, reason: 'no workspace metadata' };
    }
    await this.subscriptions.applyProviderState({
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
      purchaserUserId: mapped.purchaserUserId ?? undefined,
    });
    return { handled: true };
  }

  private async recordInvoicePayment(
    event: Stripe.Event,
    invoice: Stripe.Invoice,
    providerSubscriptionId: string,
  ): Promise<void> {
    const local = await this.prisma.subscriptions.findFirst({
      where: {
        provider: 'STRIPE',
        provider_subscription_id: providerSubscriptionId,
      },
      select: { id: true },
    });
    if (!local) return;
    const paid = event.type === 'invoice.paid';
    try {
      await this.prisma.payments.create({
        data: {
          subscription_id: local.id,
          stripe_event_id: event.id,
          provider: 'STRIPE',
          provider_event_id: event.id,
          amount_minor: paid ? invoice.amount_paid : invoice.amount_due,
          currency: invoice.currency.toUpperCase(),
          status: paid ? 'SUCCEEDED' : 'FAILED',
          receipt_url: invoice.hosted_invoice_url ?? null,
        },
      });
    } catch (error) {
      // Replay of the same event: the unique event id makes this a no-op.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return;
      }
      throw error;
    }
  }
}
