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

export const changeProtectedQuantity = (
  workspaceId: string,
  quantity: number,
) =>
  apiRequest<QuantityChangeResult>(`${base(workspaceId)}/quantity`, {
    method: "PUT",
    body: { quantity },
  });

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
