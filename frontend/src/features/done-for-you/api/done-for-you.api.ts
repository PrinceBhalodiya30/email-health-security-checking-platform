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
  } | null;
  beforeScan: ScanView | null;
  afterScan: ScanView | null;
  agreedFixes: string[];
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

export const fetchOrders = (workspaceId: string) =>
  apiRequest<OrderSummary[]>(`${base(workspaceId)}/orders`);

export const fetchOrder = (workspaceId: string, orderId: string) =>
  apiRequest<OrderDetail>(`${base(workspaceId)}/orders/${orderId}`);

export const createOrder = (workspaceId: string, domainId: string) =>
  apiRequest<{ orderId: string; checkoutUrl: string }>(
    `${base(workspaceId)}/orders`,
    {
      method: "POST",
      body: { domainId },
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
