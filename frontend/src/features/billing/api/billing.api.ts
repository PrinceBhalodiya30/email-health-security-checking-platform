import { apiRequest } from "@/lib/api/client";

/** Mirrors backend/src/modules/billing/domain/entitlements.ts (dates arrive as ISO strings). */
export type SubscriptionStatus =
  | "INCOMPLETE"
  | "INCOMPLETE_EXPIRED"
  | "TRIALING"
  | "ACTIVE"
  | "PAST_DUE"
  | "UNPAID"
  | "PAUSED"
  | "CANCELED";

export type RecurringAccessReason =
  | "NO_SUBSCRIPTION"
  | "ACTIVE"
  | "TRIALING"
  | "PAST_DUE_IN_GRACE"
  | "PAST_DUE_GRACE_EXPIRED"
  | "PERIOD_LAPSED"
  | "STATE_NOT_ENTITLED";

export interface SubscriptionState {
  id: string;
  status: SubscriptionStatus;
  quantity: number;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  inGracePeriod: boolean;
  accessEndsAt: string | null;
  reason: RecurringAccessReason;
}

export interface WorkspaceEntitlements {
  workspaceId: string;
  tier: "FREE" | "PROTECT";
  maxSavedDomains: number;
  manualScans: true;
  reportsAndHistory: true;
  scheduledMonitoring: boolean;
  continuousDmarc: boolean;
  lookalikeMonitoring: boolean;
  automatedAlerts: boolean;
  protectedDomainQuantity: number;
  subscription: SubscriptionState | null;
}

/** Outcome of a quantity change. REQUIRES_PAYMENT means nothing was granted yet. */
export type QuantityChange =
  | { status: "APPLIED" }
  | {
      status: "REQUIRES_PAYMENT";
      requestedQuantity: number;
      paymentUrl: string | null;
      /** Server-side record of the domain chosen for this extra slot (when one was sent). */
      intentId?: string;
    };

export type QuantityChangeResult = WorkspaceEntitlements & {
  quantityChange: QuantityChange;
};

export interface BillingSummary {
  entitlements: WorkspaceEntitlements;
  usage: {
    savedDomains: number;
    eligibleDomains: number;
    protectedDomains: number;
  };
  paymentsAvailable: boolean;
}

const base = (workspaceId: string) => `/workspaces/${workspaceId}/billing`;

export const fetchEntitlements = (workspaceId: string) =>
  apiRequest<WorkspaceEntitlements>(`${base(workspaceId)}/entitlements`);

export const fetchBillingSummary = (workspaceId: string) =>
  apiRequest<BillingSummary>(base(workspaceId));

/** `domainIds` (optional) is remembered server-side so the choice survives a device switch. */
export const startProtectCheckout = (
  workspaceId: string,
  quantity: number,
  domainIds?: string[],
) =>
  apiRequest<{ checkoutUrl: string }>(`${base(workspaceId)}/checkout`, {
    method: "POST",
    body:
      domainIds && domainIds.length > 0
        ? { quantity, domainIds }
        : { quantity },
  });

/** Domains chosen before paying; a hint only (OWNER/ADMIN). */
export const fetchSelectedDomains = (workspaceId: string) =>
  apiRequest<{ domainIds: string[] }>(`${base(workspaceId)}/selected-domains`);

/**
 * `domainId` (optional) is the domain to protect with the extra slot. The server remembers it and
 * switches that exact domain on once the payment provider confirms the payment.
 */
export const changeProtectedQuantity = (
  workspaceId: string,
  quantity: number,
  domainId?: string,
) =>
  apiRequest<QuantityChangeResult>(`${base(workspaceId)}/quantity`, {
    method: "PUT",
    body: domainId ? { quantity, domainId } : { quantity },
  });

export type ProtectIntentStatus =
  | "AWAITING_PAYMENT"
  | "ACTIVATING"
  | "ACTIVATED"
  | "ACTIVATION_FAILED"
  | "CANCELED"
  | "EXPIRED";

/** A domain chosen for an extra paid Protect slot (mirrors the backend view). */
export interface ProtectIntent {
  id: string;
  status: ProtectIntentStatus;
  domainId: string;
  domainName: string;
  baseQuantity: number;
  targetQuantity: number;
  /** The provider has confirmed the extra quantity. */
  paid: boolean;
  failureCode: string | null;
  retryable: boolean;
  expiresAt: string;
  activatedAt: string | null;
}

export const fetchProtectIntent = (workspaceId: string) =>
  apiRequest<{ intent: ProtectIntent | null }>(
    `${base(workspaceId)}/protect-intent`,
  );

/** Browser return from the payment page: the backend re-reads the payment state from Stripe. */
export const confirmProtectIntent = (workspaceId: string, intentId: string) =>
  apiRequest<{ intent: ProtectIntent }>(
    `${base(workspaceId)}/protect-intents/${intentId}/confirm`,
    { method: "POST" },
  );

/** Cancels an unpaid request after backing out of Stripe (OWNER only). */
export const cancelProtectIntent = (workspaceId: string, intentId: string) =>
  apiRequest<{ intent: ProtectIntent }>(
    `${base(workspaceId)}/protect-intents/${intentId}/cancel`,
    { method: "POST" },
  );

/** Safe retry: never charges again, only re-runs the activation. */
export const retryProtectIntent = (workspaceId: string, intentId: string) =>
  apiRequest<{ intent: ProtectIntent }>(
    `${base(workspaceId)}/protect-intents/${intentId}/retry`,
    { method: "POST", body: {} },
  );

/** Sync-on-return: the backend reads the session from Stripe (OWNER only) and returns entitlements. */
export const confirmProtectCheckout = (
  workspaceId: string,
  sessionId: string,
) =>
  apiRequest<WorkspaceEntitlements>(`${base(workspaceId)}/confirm-checkout`, {
    method: "POST",
    body: { sessionId },
  });

export const cancelProtect = (workspaceId: string) =>
  apiRequest<WorkspaceEntitlements>(`${base(workspaceId)}/cancel`, {
    method: "POST",
  });

export const reactivateProtect = (workspaceId: string) =>
  apiRequest<WorkspaceEntitlements>(`${base(workspaceId)}/reactivate`, {
    method: "POST",
  });

export const cancelProtectNow = (workspaceId: string) =>
  apiRequest<WorkspaceEntitlements>(`${base(workspaceId)}/cancel-now`, {
    method: "POST",
  });

export const createPortalSession = (workspaceId: string) =>
  apiRequest<{ url: string }>(`${base(workspaceId)}/portal`, {
    method: "POST",
  });

export interface PaymentRecord {
  id: string;
  amountMinor: number;
  currency: string;
  status: "SUCCEEDED" | "FAILED" | "REFUNDED" | "PARTIALLY_REFUNDED";
  kind: "PAYMENT" | "REFUND";
  receiptUrl: string | null;
  createdAt: string;
  subscriptionId: string | null;
  orderId: string | null;
  domainName: string | null;
}

export interface PaymentPage {
  items: PaymentRecord[];
  nextCursor: string | null;
}

export const fetchPayments = (workspaceId: string, cursor?: string) =>
  apiRequest<PaymentPage>(
    `${base(workspaceId)}/payments?limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
  );

export interface InvoiceRecord {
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

export const fetchInvoices = (workspaceId: string) =>
  apiRequest<InvoiceRecord[]>(`${base(workspaceId)}/invoices`);
