import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { withAuditContext } from '../../../common/audit/with-audit-context';
import Stripe from 'stripe';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  STRIPE_CONFIG,
  StripeConfig,
} from '../infrastructure/stripe/stripe-config';
import { STRIPE_CLIENT } from '../infrastructure/stripe/stripe.constants';
import {
  DoneForYouOrdersService,
  paidCheckoutInputFromSession,
} from '../../done-for-you/application/done-for-you-orders.service';
import { UnexpectedSubscriptionShapeError } from '../infrastructure/stripe/stripe-mapping';
import { syncStripeSubscription } from './stripe-subscription-sync';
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
      const message = (
        error instanceof Error ? error.message : 'unknown'
      ).slice(0, 500);
      if (isPermanentReconciliationFailure(error)) {
        return this.recordPermanentFailure(recordId, event, message);
      }
      await this.prisma.billing_webhook_events
        .update({ where: { id: recordId }, data: { error: message } })
        .catch(() => undefined);
      throw error; // transient => 500 => Stripe retries
    }
  }

  /**
   * A paid event that can never be applied as-is (e.g. the validate_subscription trigger rejects
   * the row: quantity above verified domains, purchaser no longer OWNER, over the cap; or an
   * unexpected subscription shape). Retrying would fail identically forever, so the event is
   * terminal: it is marked processed with reconciliation_status NEEDS_REVIEW (acknowledged with
   * 200 so Stripe stops retrying), logged at error level and written to the audit log for staff.
   * It stays replayable through replayStoredEvent.
   */
  private async recordPermanentFailure(
    recordId: string,
    event: Stripe.Event,
    message: string,
  ): Promise<WebhookOutcome> {
    this.logger.error(
      `Stripe event ${event.id} (${event.type}) cannot be applied and needs staff reconciliation: ${message}`,
    );
    await this.prisma.billing_webhook_events.update({
      where: { id: recordId },
      data: {
        processed_at: new Date(),
        error: message,
        reconciliation_status: 'NEEDS_REVIEW',
      },
    });
    await this.prisma.audit_logs
      .create({
        data: withAuditContext({
          actor_user_id: null,
          action: 'billing.webhook_reconciliation_required',
          entity_type: 'billing_webhook_event',
          entity_id: recordId,
          before: {},
          after: {
            providerEventId: event.id,
            eventType: event.type,
            reason: message,
          },
        }),
      })
      .catch((e: unknown) =>
        this.logger.error(
          `Could not write reconciliation audit entry event=${event.id}: ${e instanceof Error ? e.message : 'unknown'}`,
        ),
      );
    return { handled: false, reason: 'reconciliation required' };
  }

  /**
   * Replays a stored event after staff fixed the cause (e.g. verified more domains). Handlers
   * re-read current Stripe state, so replay is safe and idempotent. Throws when the stored payload
   * was already redacted by the retention job.
   */
  async replayStoredEvent(recordId: string): Promise<WebhookOutcome> {
    const row = await this.prisma.billing_webhook_events.findUnique({
      where: { id: recordId },
    });
    if (!row || row.provider !== 'STRIPE') {
      throw new BadRequestException('Unknown webhook event.');
    }
    if (row.payload_redacted_at) {
      throw new BadRequestException(
        'The stored event payload was redacted and cannot be replayed.',
      );
    }
    const outcome = await this.handle(row.payload as unknown as Stripe.Event);
    await this.prisma.billing_webhook_events.update({
      where: { id: recordId },
      data: {
        processed_at: row.processed_at ?? new Date(),
        error: null,
        reconciliation_status: 'RESOLVED',
      },
    });
    return outcome;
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
      case 'charge.dispute.created':
      case 'charge.dispute.updated':
      case 'charge.dispute.closed':
        return this.recordDispute(event.type, event.data.object);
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
      case 'invoice.payment_action_required':
        return this.recordPaymentActionRequired(event, event.data.object);
      case 'invoice.paid':
      case 'invoice.payment_failed': {
        const invoice = event.data.object;
        const subId = this.invoiceSubscriptionId(invoice);
        if (!subId)
          return { handled: false, reason: 'invoice without subscription' };
        const outcome = await this.syncSubscription(
          subId,
          event.type === 'invoice.payment_failed'
            ? this.failedInvoiceDate(invoice)
            : null,
        );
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
    return this.doneForYou.markPaid(
      paidCheckoutInputFromSession(session, event.id),
    );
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

    const order = await this.findOrderForCharge(
      chargeId,
      paymentIntent,
      charge.metadata?.orderId ?? null,
    );
    let subscription: { id: string } | null = null;
    if (!order && invoiceSubId) {
      subscription = await this.prisma.subscriptions.findFirst({
        where: { provider: 'STRIPE', provider_subscription_id: invoiceSubId },
        select: { id: true },
      });
    }
    const isDfyCharge = charge.metadata?.product === 'DONE_FOR_YOU';
    if (!order && !subscription && customer && !isDfyCharge) {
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
    // One transaction: ledger rows, order status, job cancellation and the audit entry commit together.
    const notify = await this.prisma.$transaction(async (tx) => {
      const newRefundIds: string[] = [];
      for (const refund of refunds.data) {
        if (refund.status !== 'succeeded') continue;
        const seen = await tx.payments.findFirst({
          where: { stripe_event_id: `refund:${refund.id}` },
          select: { id: true },
        });
        if (seen) continue;
        await tx.payments.create({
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
            provider_charge_id: chargeId,
          },
        });
        newRefundIds.push(refund.id);
      }
      if (!order || charge.amount_refunded <= 0) return false;
      const fullyRefunded = charge.amount_refunded >= charge.amount;
      const status = fullyRefunded ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
      let cancelledJobs = 0;
      await tx.orders.update({ where: { id: order.id }, data: { status } });
      if (fullyRefunded) {
        const res = await tx.service_jobs.updateMany({
          where: {
            order_id: order.id,
            status: { notIn: ['DONE', 'CANCELED'] },
          },
          data: { status: 'CANCELED' },
        });
        cancelledJobs = res.count;
      }
      if (newRefundIds.length > 0 || cancelledJobs > 0) {
        await tx.audit_logs.create({
          data: withAuditContext({
            actor_user_id: null,
            action: 'billing.order_refunded',
            entity_type: 'order',
            entity_id: order.id,
            before: {},
            after: {
              orderStatus: status,
              refundIds: newRefundIds,
              chargeId,
              amountRefundedMinor: charge.amount_refunded,
              jobsCancelled: cancelledJobs,
            },
          }),
        });
        return true;
      }
      return false;
    });
    // After commit: a failed enqueue leaves a durable retry marker and never undoes the refund.
    if (order && notify) {
      await this.doneForYou
        .notifyRefund(order.id, charge.amount_refunded)
        .catch((e: unknown) =>
          this.logger.warn(
            `Could not queue refund email order=${order.id}: ${e instanceof Error ? e.message : 'unknown'}`,
          ),
        );
    }
    return { handled: true };
  }

  /**
   * The Done for You order a charge belongs to: by the charge id recorded when it was paid, by
   * payment intent, or by the order id this application wrote into the Stripe metadata.
   */
  private async findOrderForCharge(
    chargeId: string | null,
    paymentIntent: string | null,
    metaOrderId: string | null,
  ): Promise<{ id: string } | null> {
    const paidRow = chargeId
      ? await this.prisma.payments.findFirst({
          where: { provider_charge_id: chargeId, order_id: { not: null } },
          select: { order_id: true },
        })
      : null;
    const clauses: Prisma.ordersWhereInput[] = [
      ...(paymentIntent
        ? [
            { provider_payment_id: paymentIntent },
            { stripe_payment_intent_id: paymentIntent },
          ]
        : []),
      ...(metaOrderId ? [{ id: metaOrderId }] : []),
      ...(paidRow?.order_id ? [{ id: paidRow.order_id }] : []),
    ];
    if (clauses.length === 0) return null;
    return this.prisma.orders.findFirst({
      where: { OR: clauses },
      select: { id: true },
    });
  }

  /**
   * A chargeback is money the business may lose and evidence it must submit by a deadline, so it
   * is surfaced in the audit log (and as an error log line) against the order or subscription.
   * Nothing is cancelled automatically: staff decide. Replays are collapsed by webhook dedupe.
   */
  private async recordDispute(
    type: string,
    dispute: Stripe.Dispute,
  ): Promise<WebhookOutcome> {
    const chargeId =
      typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id;
    const paymentIntent =
      typeof dispute.payment_intent === 'string'
        ? dispute.payment_intent
        : (dispute.payment_intent?.id ?? null);
    const order = await this.findOrderForCharge(
      chargeId ?? null,
      paymentIntent,
      dispute.metadata?.orderId ?? null,
    );
    this.logger.error(
      `Stripe dispute ${type} id=${dispute.id} status=${dispute.status} reason=${dispute.reason} order=${order?.id ?? 'unknown'}: staff action needed`,
    );
    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: null,
        action: `billing.${type.replace('charge.', '').replace('.', '_')}`,
        entity_type: order ? 'order' : 'charge',
        entity_id: order?.id ?? chargeId ?? dispute.id,
        before: {},
        after: {
          disputeId: dispute.id,
          chargeId: chargeId ?? null,
          status: dispute.status,
          reason: dispute.reason,
          amountMinor: dispute.amount,
          currency: dispute.currency,
          evidenceDueBy: dispute.evidence_details?.due_by
            ? new Date(dispute.evidence_details.due_by * 1000).toISOString()
            : null,
        },
      }),
    });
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

  private syncSubscription(
    subscriptionId: string,
    pastDueSinceHint: Date | null = null,
  ): Promise<WebhookOutcome> {
    // Current state from Stripe, not the event payload (ordering safety).
    return syncStripeSubscription(
      this.stripe,
      this.subscriptions,
      subscriptionId,
      { pastDueSinceHint },
    );
  }

  /** When the renewal invoice fell due (grace anchor hint); never used to extend an existing anchor. */
  private failedInvoiceDate(invoice: Stripe.Invoice): Date | null {
    const seconds = invoice.due_date ?? invoice.created;
    return typeof seconds === 'number' ? new Date(seconds * 1000) : null;
  }

  /**
   * The customer must complete authentication (SCA/3DS) for an invoice. Nothing is granted or
   * revoked here; the current subscription state is synced and the occurrence is persisted to the
   * audit log (and logged) so support can see why a renewal is stuck. No customer notification
   * mechanism exists for billing events yet: Stripe's own hosted emails prompt the customer.
   */
  private async recordPaymentActionRequired(
    event: Stripe.Event,
    invoice: Stripe.Invoice,
  ): Promise<WebhookOutcome> {
    const subId = this.invoiceSubscriptionId(invoice);
    if (!subId)
      return { handled: false, reason: 'invoice without subscription' };
    const outcome = await this.syncSubscription(subId);
    const local = await this.prisma.subscriptions.findFirst({
      where: { provider: 'STRIPE', provider_subscription_id: subId },
      select: { id: true, workspace_id: true },
    });
    this.logger.warn(
      `Payment action required invoice=${invoice.id} subscription=${subId} workspace=${local?.workspace_id ?? 'unknown'}`,
    );
    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: null,
        action: 'billing.payment_action_required',
        entity_type: local ? 'subscription' : 'invoice',
        entity_id: local?.id ?? invoice.id ?? event.id,
        before: {},
        after: {
          invoiceId: invoice.id ?? null,
          providerSubscriptionId: subId,
          amountDueMinor: invoice.amount_due,
          currency: invoice.currency.toUpperCase(),
        },
      }),
    });
    return outcome;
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

/**
 * Failures retrying cannot fix: a billing rule rejected the change (ConflictException from the
 * database-rule translation) or the Stripe subscription is not a Protect subscription. Everything
 * else (network, Stripe 5xx, DB outage) is transient and keeps returning 5xx.
 */
export function isPermanentReconciliationFailure(error: unknown): boolean {
  return (
    error instanceof ConflictException ||
    error instanceof UnexpectedSubscriptionShapeError
  );
}
