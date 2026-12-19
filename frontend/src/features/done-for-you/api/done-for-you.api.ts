import { apiRequest } from "@/lib/api/client";

export type CustomerOrderStatus =
  | "PENDING_PAYMENT"
  | "PAYMENT_FAILED"
  | "PAID"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "CANCELLED"
  | "PARTIALLY_REFUNDED"
  | "REFUNDED";

export interface OrderProgress {
  percent: number;
  stage: string;
  waitingOnCustomer: boolean;
}

export interface OrderSummary {
  id: string;
  status: CustomerOrderStatus;
  progress: OrderProgress;
  domainId: string | null;
  domainName: string | null;
  amountMinor: number;
  currency: string;
  createdAt: string;
  paidAt: string | null;
}

export interface ReportScan {
  scanId: string;
  score: number | null;
  grade: string | null;
  completedAt: string | null;
}

export interface CompletionReport {
  generatedAt: string;
  domain: string;
  before: ReportScan | null;
  after: ReportScan | null;
  scoreChange: number | null;
  agreedFixes: string[];
  fixPlanSteps: string[];
  teamNotes: string | null;
  summary: string;
  /** Absent on reports completed before this evidence existed. */
  dnsEvidence?: {
    note: string;
    truncated: boolean;
    changes: {
      name: string;
      type: string;
      change: "ADDED" | "REMOVED" | "CHANGED";
      before: string[];
      after: string[];
    }[];
  };
  /** DNS edits made by our team and verified, with exact before/after values. */
  appliedChanges?: {
    at: string;
    action: string;
    service: string | null;
    records: {
      op: string;
      type: string;
      name: string;
      before: string | null;
      after: string | null;
    }[];
  }[];
  outstanding?: {
    truncated: boolean;
    items: {
      checkType: string;
      status: "FAIL" | "WARNING" | "NOT_ASSESSED";
      summary: string | null;
    }[];
  };
  platformEvidence?: {
    platform: string;
    note: string | null;
    recordedAt: string | null;
  }[];
}

export interface ScanView {
  id: string;
  score: number | null;
  grade: string | null;
  completedAt: string | null;
}

export interface OrderDetail extends OrderSummary {
  job: {
    status: string;
    startedAt: string | null;
    completedAt: string | null;
    dnsHost: string | null;
    customerNotes: string | null;
    /** Written by our team for the customer. */
    teamNotes: string | null;
  } | null;
  beforeScan: ScanView | null;
  afterScan: ScanView | null;
  agreedFixes: string[];
  /** Customer's explicit approval of the current `agreedFixes` list (null until approved). */
  agreedFixesApproval: {
    approvedAt: string;
    approvedByUserId: string;
  } | null;
  /** Sending platforms in scope and when the customer authorised DNS changes (null for older orders). */
  platforms: string[];
  /** The one unlisted platform the customer named when they chose Other. */
  otherPlatformName: string | null;
  /** The order is still payable but the last payment attempt was declined. */
  lastPaymentFailed: boolean;
  authorisedAt: string | null;
  /** The one automated verification scan after completion; null until the job is done. */
  followUp: {
    status: "SCHEDULED" | "RUNNING" | "COMPLETE" | "FAILED" | "SKIPPED";
    dueAt: string;
    completedAt: string | null;
    afterScore: number | null;
    followUpScore: number | null;
    regressed: boolean;
  } | null;
  fixPlanSteps: string[];
  completionReport: CompletionReport | null;
  payments: Array<{
    id: string;
    amountMinor: number;
    currency: string;
    status: string;
    kind: "PAYMENT" | "REFUND";
    receiptUrl: string | null;
    createdAt: string;
  }>;
}

const base = (workspaceId: string) => `/workspaces/${workspaceId}/done-for-you`;

/** Newest first, 100 per page. Pass the last item's `createdAt` as `before` for the next page. */
export const fetchOrders = (workspaceId: string, before?: string) =>
  apiRequest<OrderSummary[]>(
    `${base(workspaceId)}/orders${before ? `?before=${encodeURIComponent(before)}` : ""}`,
  );

export const fetchOrder = (workspaceId: string, orderId: string) =>
  apiRequest<OrderDetail>(`${base(workspaceId)}/orders/${orderId}`);

export interface CreateOrderInput {
  domainId: string;
  platforms: string[];
  otherPlatformName?: string;
  authorisationAccepted: boolean;
}

export const createOrder = (workspaceId: string, input: CreateOrderInput) =>
  apiRequest<{ orderId: string; checkoutUrl: string }>(
    `${base(workspaceId)}/orders`,
    {
      method: "POST",
      body: input,
    },
  );

export const resumeOrderCheckout = (workspaceId: string, orderId: string) =>
  apiRequest<{ orderId: string; checkoutUrl: string }>(
    `${base(workspaceId)}/orders/${orderId}/checkout`,
    { method: "POST" },
  );

/** Sync-on-return: the backend reads the session from Stripe (OWNER only) and returns the order. */
export const confirmOrderCheckout = (
  workspaceId: string,
  orderId: string,
  sessionId: string,
) =>
  apiRequest<OrderDetail>(
    `${base(workspaceId)}/orders/${orderId}/confirm-checkout`,
    { method: "POST", body: { sessionId } },
  );

export const cancelOrder = (workspaceId: string, orderId: string) =>
  apiRequest<OrderDetail>(`${base(workspaceId)}/orders/${orderId}/cancel`, {
    method: "POST",
  });

export const updateJobDetails = (
  workspaceId: string,
  orderId: string,
  body: { dnsHost?: string; customerNotes?: string },
) =>
  apiRequest<OrderDetail>(`${base(workspaceId)}/orders/${orderId}/job`, {
    method: "PATCH",
    body,
  });

export const approveAgreedFixes = (workspaceId: string, orderId: string) =>
  apiRequest<OrderDetail>(
    `${base(workspaceId)}/orders/${orderId}/approve-fixes`,
    { method: "POST" },
  );
