import type { CustomerOrderStatus } from "./api/done-for-you.api";

export const ORDER_STATUS_LABEL: Record<CustomerOrderStatus, string> = {
  PENDING_PAYMENT: "Waiting for payment",
  PAYMENT_FAILED: "Payment failed",
  PAID: "Paid, queued",
  IN_PROGRESS: "In progress",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  PARTIALLY_REFUNDED: "Partially refunded",
  REFUNDED: "Refunded",
};

export type StatusTone = "neutral" | "info" | "success" | "warning" | "danger";

export const ORDER_STATUS_TONE: Record<CustomerOrderStatus, StatusTone> = {
  PENDING_PAYMENT: "warning",
  PAYMENT_FAILED: "danger",
  PAID: "info",
  IN_PROGRESS: "info",
  COMPLETED: "success",
  CANCELLED: "neutral",
  PARTIALLY_REFUNDED: "warning",
  REFUNDED: "neutral",
};

export { isSafeCheckoutUrl } from "@/features/billing/safe-url";
