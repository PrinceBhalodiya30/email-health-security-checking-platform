import {
  BadGatewayException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import Stripe from 'stripe';
import {
  decodeDomainSelection,
  encodeDomainSelection,
} from './domain-selection-metadata';
import {
  domainSelectionKey,
  OpenSubscriptionCheckout,
  PaymentProviderPort,
  ProviderInvoice,
  QuantityChangeOutcome,
} from '../../application/payment-provider.port';

/** Hosted payment page of an expanded invoice; only https addresses are ever returned. */
function hostedInvoiceUrl(
  invoice: string | Stripe.Invoice | null | undefined,
): string | null {
  if (!invoice || typeof invoice === 'string') return null;
  const url = invoice.hosted_invoice_url;
  return url && url.startsWith('https://') ? url : null;
}

/**
 * Stripe adapter (mode selected via STRIPE_MODE; live mode requires STRIPE_LIVE_ENABLED=true). It only asks Stripe to do things;
 * the database changes after a confirmed webhook, never after a checkout redirect.
 */
@Injectable()
export class StripePaymentProvider implements PaymentProviderPort {
  readonly code = 'STRIPE';

  get protectPriceId(): string | null {
    return this.priceId;
  }
  private readonly logger = new Logger(StripePaymentProvider.name);

  constructor(
    private readonly stripe: Stripe,
    private readonly priceId: string | null,
    private readonly appBaseUrl: string,
    /** Expected Protect unit price (minor units) and currency; checked against Stripe once. */
    private readonly expected: { unitMinor: number; currency: string } = {
      unitMinor: 900,
      currency: 'GBP',
    },
    /** Done for You one-time price (id and approved amount); null when not configured. */
    private readonly oneTime: {
      priceId: string;
      amountMinor: number;
      currency: string;
    } | null = null,
  ) {}

  private oneTimeVerified = false;

  private unavailable(code: string): never {
    throw new ServiceUnavailableException({
      statusCode: 503,
      error: 'Service Unavailable',
      message: 'Online payments are temporarily unavailable.',
      code,
    });
  }

  /** Done for You price must be an active one-time price with the approved amount and currency. */
  private async assertOneTimePrice(): Promise<string> {
    if (!this.oneTime) this.unavailable('PAYMENT_PROVIDER_NOT_CONFIGURED');
    if (this.oneTimeVerified) return this.oneTime.priceId;
    const price = await this.stripe.prices.retrieve(this.oneTime.priceId);
    const problems: string[] = [];
    if (!price.active) problems.push('inactive');
    if (price.type !== 'one_time') problems.push('not one-time');
    if (price.billing_scheme !== 'per_unit') problems.push('not per-unit');
    if (price.unit_amount !== this.oneTime.amountMinor) problems.push('amount');
    if (price.currency.toUpperCase() !== this.oneTime.currency) {
      problems.push('currency');
    }
    if (problems.length > 0) {
      this.logger.error(
        `Done for You price ${this.oneTime.priceId} does not match the approved pricing: ${problems.join(', ')}`,
      );
      this.unavailable('PAYMENT_PRICE_MISCONFIGURED');
    }
    this.oneTimeVerified = true;
    return this.oneTime.priceId;
  }

  private priceVerified = false;

  /**
   * The configured Price must be what the product promises: active, per-unit, monthly, and the
   * approved amount and currency. Checked against Stripe on first use, so a wrong price id fails
   * closed instead of charging the wrong amount.
   */
  private async assertProtectPrice(): Promise<string> {
    const priceId = this.priceId;
    if (!priceId) return this.unavailable('PAYMENT_PROVIDER_NOT_CONFIGURED');
    if (this.priceVerified) return priceId;
    const price = await this.stripe.prices.retrieve(priceId);
    const problems: string[] = [];
    if (!price.active) problems.push('inactive');
    if (price.type !== 'recurring' || price.recurring?.interval !== 'month') {
      problems.push('not monthly recurring');
    }
    if (price.recurring?.interval_count !== 1) problems.push('interval count');
    if (price.recurring?.usage_type !== 'licensed')
      problems.push('not licensed');
    if (price.billing_scheme !== 'per_unit') problems.push('not per-unit');
    if (price.unit_amount !== this.expected.unitMinor) problems.push('amount');
    if (price.currency.toUpperCase() !== this.expected.currency) {
      problems.push('currency');
    }
    if (problems.length > 0) {
      this.logger.error(
        `Protect price ${priceId} does not match the approved pricing: ${problems.join(', ')}`,
      );
      throw new ServiceUnavailableException({
        statusCode: 503,
        error: 'Service Unavailable',
        message: 'Online payments are temporarily unavailable.',
        code: 'PAYMENT_PRICE_MISCONFIGURED',
      });
    }
    this.priceVerified = true;
    return priceId;
  }

  async createCustomer(input: {
    workspaceId: string;
    email: string | null;
    name: string | null;
  }): Promise<{ customerId: string }> {
    try {
      const customer = await this.stripe.customers.create(
        {
          ...(input.email ? { email: input.email } : {}),
          ...(input.name ? { name: input.name } : {}),
          metadata: { workspaceId: input.workspaceId },
        },
        { idempotencyKey: `workspace-customer-${input.workspaceId}` },
      );
      return { customerId: customer.id };
    } catch (error) {
      throw this.translate(error, 'create customer');
    }
  }

  async createSubscriptionCheckout(input: {
    workspaceId: string;
    customerId: string;
    quantity: number;
    purchaserUserId: string;
    domainIds?: string[];
    replacesSessionId?: string;
  }): Promise<{ checkoutUrl: string; sessionId?: string }> {
    const base = `${this.appBaseUrl.replace(/\/+$/, '')}/dashboard/workspaces/${input.workspaceId}/billing`;
    const selection = encodeDomainSelection(input.domainIds ?? []);
    const selectionKey = domainSelectionKey(input.domainIds ?? []);
    const metadata = {
      workspaceId: input.workspaceId,
      purchaserUserId: input.purchaserUserId,
    };
    // Recorded on the session (not on the subscription) so an open session can be matched later.
    const sessionMetadata = {
      ...metadata,
      checkoutQuantity: String(input.quantity),
      checkoutSelectionKey: selectionKey,
    };
    try {
      const priceId = await this.assertProtectPrice();
      const session = await this.stripe.checkout.sessions.create(
        {
          mode: 'subscription',
          customer: input.customerId,
          line_items: [{ price: priceId, quantity: input.quantity }],
          client_reference_id: input.workspaceId,
          metadata: sessionMetadata,
          // The chosen domains live on the subscription only; the session metadata is unchanged.
          subscription_data: { metadata: { ...metadata, ...selection } },
          success_url: `${base}?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${base}?checkout=canceled`,
        },
        {
          // A double click within the same minute reuses the same Checkout Session.
          idempotencyKey: `protect-checkout-${input.workspaceId}-${input.purchaserUserId}-${input.quantity}-${selectionKey}-${input.replacesSessionId ?? 'new'}-${Math.floor(Date.now() / 60_000)}`,
        },
      );
      if (!session.url) {
        throw new ServiceUnavailableException(
          'The payment provider did not return a checkout address.',
        );
      }
      return { checkoutUrl: session.url, sessionId: session.id };
    } catch (error) {
      throw this.translate(error, 'create checkout');
    }
  }

  async findOpenSubscriptionCheckout(input: {
    customerId: string;
    workspaceId: string;
  }): Promise<OpenSubscriptionCheckout[]> {
    try {
      const page = await this.stripe.checkout.sessions.list({
        customer: input.customerId,
        status: 'open',
        limit: 20,
      });
      return page.data
        .filter(
          (s) =>
            s.mode === 'subscription' &&
            (s.metadata?.workspaceId ?? s.client_reference_id) ===
              input.workspaceId,
        )
        .map((s) => {
          const q = Number(s.metadata?.checkoutQuantity);
          return {
            sessionId: s.id,
            checkoutUrl: s.url && s.url.startsWith('https://') ? s.url : null,
            quantity: Number.isInteger(q) ? q : null,
            selectionKey: s.metadata?.checkoutSelectionKey ?? null,
          };
        });
    } catch (error) {
      throw this.translate(error, 'list open checkout sessions');
    }
  }

  async getSelectedDomainIds(input: {
    providerSubscriptionId: string;
  }): Promise<string[]> {
    try {
      const sub = await this.stripe.subscriptions.retrieve(
        input.providerSubscriptionId,
      );
      return decodeDomainSelection(sub.metadata);
    } catch (error) {
      throw this.translate(error, 'read selected domains');
    }
  }

  async updateSubscriptionQuantity(input: {
    workspaceId: string;
    providerSubscriptionId: string;
    quantity: number;
    intentId?: string;
  }): Promise<QuantityChangeOutcome> {
    try {
      const sub = await this.stripe.subscriptions.retrieve(
        input.providerSubscriptionId,
        { expand: ['latest_invoice'] },
      );
      const item = sub.items.data[0];
      if (!item) throw new Error('subscription has no items');
      // A previous increase is still waiting for payment: never stack another change on top of it.
      if (sub.pending_update) {
        return {
          status: 'REQUIRES_PAYMENT',
          paymentUrl: hostedInvoiceUrl(sub.latest_invoice),
        };
      }
      const current = item.quantity ?? 0;
      if (input.quantity <= current) {
        // Decrease: apply immediately with no proration credit so future upgrades are not offset to £0.
        await this.stripe.subscriptions.update(input.providerSubscriptionId, {
          items: [{ id: item.id, quantity: input.quantity }],
          proration_behavior: 'none',
        });
        return { status: 'APPLIED' };
      }
      // Increase: never charge the saved card silently. The customer confirms the new quantity and
      // the prorated amount on a Stripe-hosted page. Nothing changes at Stripe (or locally) until
      // they confirm; the resulting subscription webhook then syncs domain_count.
      const customerId =
        typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
      const session = await this.stripe.billingPortal.sessions.create({
        customer: customerId,
        return_url: `${this.appBaseUrl.replace(/\/+$/, '')}/dashboard/workspaces/${input.workspaceId}/billing`,
        flow_data: {
          type: 'subscription_update_confirm',
          subscription_update_confirm: {
            subscription: input.providerSubscriptionId,
            items: [{ id: item.id, quantity: input.quantity }],
          },
          after_completion: {
            type: 'redirect',
            redirect: {
              return_url: `${this.appBaseUrl.replace(/\/+$/, '')}/dashboard/workspaces/${input.workspaceId}/billing?quantity=updated${input.intentId ? `&intent=${encodeURIComponent(input.intentId)}` : ''}`,
            },
          },
        },
      });
      return {
        status: 'REQUIRES_PAYMENT',
        paymentUrl: session.url.startsWith('https://') ? session.url : null,
      };
    } catch (error) {
      throw this.translate(error, 'update quantity');
    }
  }

  async cancelSubscriptionAtPeriodEnd(input: {
    providerSubscriptionId: string;
  }): Promise<void> {
    try {
      await this.stripe.subscriptions.update(input.providerSubscriptionId, {
        cancel_at_period_end: true,
      });
    } catch (error) {
      throw this.translate(error, 'cancel');
    }
  }

  async createOneTimeCheckout(input: {
    orderId: string;
    workspaceId: string;
    customerId: string;
    purchaserUserId: string;
    attemptKey?: string;
  }): Promise<{ checkoutUrl: string; sessionId: string }> {
    const base = `${this.appBaseUrl.replace(/\/+$/, '')}/dashboard/orders/${input.orderId}`;
    const metadata = {
      orderId: input.orderId,
      workspaceId: input.workspaceId,
      purchaserUserId: input.purchaserUserId,
      product: 'DONE_FOR_YOU',
    };
    try {
      const priceId = await this.assertOneTimePrice();
      const session = await this.stripe.checkout.sessions.create(
        {
          mode: 'payment',
          // Card only: delayed methods (e.g. Bacs) complete asynchronously and are not handled here.
          allowed_payment_method_types: ['card'],
          // A Stripe invoice/receipt document for the one-time purchase (shown in billing history).
          invoice_creation: { enabled: true },
          customer: input.customerId,
          line_items: [{ price: priceId, quantity: 1 }],
          client_reference_id: input.orderId,
          metadata,
          payment_intent_data: { metadata },
          success_url: `${base}?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${base}?checkout=canceled`,
        },
        {
          idempotencyKey: `dfy-checkout-${input.orderId}-${input.attemptKey ?? 'initial'}-${Math.floor(Date.now() / 60_000)}`,
        },
      );
      if (!session.url) {
        throw new ServiceUnavailableException(
          'The payment provider did not return a checkout address.',
        );
      }
      return { checkoutUrl: session.url, sessionId: session.id };
    } catch (error) {
      throw this.translate(error, 'create one-time checkout');
    }
  }

  async expireCheckoutSession(input: { sessionId: string }): Promise<void> {
    try {
      await this.stripe.checkout.sessions.expire(input.sessionId);
    } catch (error) {
      // Already completed or expired sessions cannot be expired; that is fine.
      this.logger.warn(
        `Could not expire checkout session ${input.sessionId}: ${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
  }

  async reactivateSubscription(input: {
    providerSubscriptionId: string;
  }): Promise<void> {
    try {
      await this.stripe.subscriptions.update(input.providerSubscriptionId, {
        cancel_at_period_end: false,
      });
    } catch (error) {
      throw this.translate(error, 'reactivate');
    }
  }

  async cancelSubscriptionImmediately(input: {
    providerSubscriptionId: string;
  }): Promise<void> {
    try {
      await this.stripe.subscriptions.cancel(input.providerSubscriptionId, {
        invoice_now: false,
        prorate: false,
      });
    } catch (error) {
      throw this.translate(error, 'cancel now');
    }
  }

  async createPortalSession(input: {
    customerId: string;
    workspaceId: string;
  }): Promise<{ url: string }> {
    try {
      const session = await this.stripe.billingPortal.sessions.create({
        customer: input.customerId,
        return_url: `${this.appBaseUrl.replace(/\/+$/, '')}/dashboard/workspaces/${input.workspaceId}/billing`,
      });
      return { url: session.url };
    } catch (error) {
      throw this.translate(error, 'create portal session');
    }
  }

  async listInvoices(input: {
    customerId: string;
    limit: number;
  }): Promise<ProviderInvoice[]> {
    try {
      const page = await this.stripe.invoices.list({
        customer: input.customerId,
        limit: input.limit,
      });
      return page.data
        .filter((i) => i.status !== 'draft')
        .map((i) => ({
          id: i.id,
          number: i.number ?? null,
          status: i.status ?? null,
          amountDueMinor: i.amount_due,
          amountPaidMinor: i.amount_paid,
          currency: i.currency.toUpperCase(),
          createdAt: new Date(i.created * 1000).toISOString(),
          hostedInvoiceUrl: i.hosted_invoice_url ?? null,
          invoicePdfUrl: i.invoice_pdf ?? null,
        }));
    } catch (error) {
      throw this.translate(error, 'list invoices');
    }
  }

  /** Provider failures become a generic 502; details go to logs only (no keys or payloads). */
  private translate(error: unknown, action: string): Error {
    if (error instanceof ServiceUnavailableException) return error;
    const detail =
      error instanceof Error
        ? `${error.name}: ${error.message.slice(0, 200)}`
        : 'unknown error';
    this.logger.error(`Stripe ${action} failed: ${detail}`);
    return new BadGatewayException(
      'The payment provider could not complete the request. Please try again.',
    );
  }
}
