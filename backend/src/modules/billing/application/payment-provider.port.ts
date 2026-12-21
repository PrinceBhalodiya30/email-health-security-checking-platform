/**
 * Payment-provider abstraction. Stripe is the only provider. The port keeps the application independent of the
 * Stripe SDK; when Stripe is not configured the unconfigured provider is bound and every call
 * fails closed.
 */
import { createHash } from 'node:crypto';

export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

/** Stable short hash of a chosen domain-id set (order and duplicates ignored); '' hashes the empty set. */
export function domainSelectionKey(domainIds: readonly string[] = []): string {
  return createHash('sha256')
    .update([...new Set(domainIds)].sort().join(','))
    .digest('hex')
    .slice(0, 12);
}

export interface PaymentProviderPort {
  /** Upper-case provider code stored in provider columns (e.g. 'STRIPE'); null when unconfigured. */
  readonly code: string | null;
  /** Configured Protect price id; used to assert the subscription shape. Null/undefined = not checked. */
  readonly protectPriceId?: string | null;
  /** Creates the provider customer for a workspace (idempotent per workspace at the provider). */
  createCustomer(input: {
    workspaceId: string;
    email: string | null;
    name: string | null;
  }): Promise<{ customerId: string }>;
  createSubscriptionCheckout(input: {
    workspaceId: string;
    /** Provider customer of the workspace (see BillingCustomerService). */
    customerId: string;
    quantity: number;
    /** The authenticated workspace OWNER starting the checkout (recorded as the purchaser). */
    purchaserUserId: string;
    /** Optional pre-payment domain choice, kept as a hint on the provider subscription. */
    domainIds?: string[];
    /** Session being replaced (expired just before); keeps the provider idempotency key distinct. */
    replacesSessionId?: string;
  }): Promise<{ checkoutUrl: string; sessionId?: string }>;
  /**
   * The still-open Protect subscription Checkout Session for this workspace/customer, if any, with
   * the quantity and domain selection it was created for (null when unknown).
   */
  findOpenSubscriptionCheckout(input: {
    customerId: string;
    workspaceId: string;
  }): Promise<OpenSubscriptionCheckout[]>;
  /** Domain ids the owner chose at checkout (hint only; callers must re-validate them). */
  getSelectedDomainIds(input: {
    providerSubscriptionId: string;
  }): Promise<string[]>;
  /**
   * One-time Done for You checkout for an existing PENDING order. The provider verifies the
   * configured price (amount, currency, one-time) before any session is created.
   */
  createOneTimeCheckout(input: {
    orderId: string;
    workspaceId: string;
    customerId: string;
    purchaserUserId: string;
    attemptKey?: string;
  }): Promise<{ checkoutUrl: string; sessionId: string }>;
  /** Best effort: stops an unpaid checkout session from being completed later. */
  expireCheckoutSession(input: { sessionId: string }): Promise<void>;
  /**
   * Every increase returns REQUIRES_PAYMENT with a provider-hosted page where the customer confirms
   * and pays; nothing changes until the provider confirms via webhook. Decreases return APPLIED.
   * Entitlement must only be granted for APPLIED.
   */
  updateSubscriptionQuantity(input: {
    workspaceId: string;
    providerSubscriptionId: string;
    quantity: number;
    /** Protect activation intent echoed on the hosted-page return URL so the return can find it. */
    intentId?: string;
  }): Promise<QuantityChangeOutcome>;
  cancelSubscriptionAtPeriodEnd(input: {
    providerSubscriptionId: string;
  }): Promise<void>;
  /** Undoes a pending cancel-at-period-end while the subscription is still running. */
  reactivateSubscription(input: {
    providerSubscriptionId: string;
  }): Promise<void>;
  /** Ends the subscription now (no proration credit, no final invoice). */
  cancelSubscriptionImmediately(input: {
    providerSubscriptionId: string;
  }): Promise<void>;
  /** Short-lived hosted page where the customer manages payment method and invoices. */
  createPortalSession(input: {
    customerId: string;
    workspaceId: string;
  }): Promise<{ url: string }>;
  listInvoices(input: {
    customerId: string;
    limit: number;
  }): Promise<ProviderInvoice[]>;
}

export interface OpenSubscriptionCheckout {
  sessionId: string;
  checkoutUrl: string | null;
  quantity: number | null;
  /** Stable hash of the chosen domain ids ('' when none), as written at creation. */
  selectionKey: string | null;
}

export type QuantityChangeOutcome =
  | { status: 'APPLIED' }
  | { status: 'REQUIRES_PAYMENT'; paymentUrl: string | null };

/** Provider-neutral invoice view. Invoices are read from the provider, never copied locally. */
export interface ProviderInvoice {
  id: string;
  number: string | null;
  status: string | null;
  amountDueMinor: number;
  amountPaidMinor: number;
  currency: string;
  createdAt: string;
  hostedInvoiceUrl: string | null;
  invoicePdfUrl: string | null;
}
