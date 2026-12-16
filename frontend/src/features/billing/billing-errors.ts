import { ApiError } from "@/lib/api/client";

export type BillingErrorKind =
  | "PLAN_REQUIRED"
  | "RATE_LIMITED"
  | "PAYMENTS_UNAVAILABLE"
  | "FORBIDDEN"
  | "OTHER";

/**
 * Classifies an API error.
 *
 * The backend sends a machine-readable `code` (PROTECT_REQUIRED, PAYMENT_GRACE_EXPIRED,
 * NO_PROTECTED_CAPACITY, DMARC_UPLOAD_LIMIT, PAYMENT_PROVIDER_NOT_CONFIGURED) but its global
 * exception filter currently strips it from the response body. Until that is fixed we rely on the
 * HTTP status (402 plan, 429 quota, 503 payments, 403 permission), and prefer `code` when present.
 * The human-readable message always comes from the backend.
 */
export function classifyBillingError(error: unknown): BillingErrorKind {
  if (!(error instanceof ApiError)) return "OTHER";
  if (error.code === "PAYMENT_PROVIDER_NOT_CONFIGURED")
    return "PAYMENTS_UNAVAILABLE";
  if (error.code === "DMARC_UPLOAD_LIMIT") return "RATE_LIMITED";
  switch (error.statusCode) {
    case 402:
      return "PLAN_REQUIRED";
    case 429:
      return "RATE_LIMITED";
    case 503:
      return "PAYMENTS_UNAVAILABLE";
    case 403:
      return "FORBIDDEN";
    default:
      return "OTHER";
  }
}

const FALLBACKS: Record<BillingErrorKind, string> = {
  PLAN_REQUIRED:
    "This feature needs an active Protect subscription for this workspace.",
  RATE_LIMITED: "Too many requests. Please try again later.",
  PAYMENTS_UNAVAILABLE:
    "Payments are not available yet, so a subscription cannot be started.",
  FORBIDDEN: "You do not have permission to do this in this workspace.",
  OTHER: "Something went wrong. Please try again.",
};

export function billingErrorMessage(error: unknown): string {
  const kind = classifyBillingError(error);
  if (kind === "PAYMENTS_UNAVAILABLE") return FALLBACKS.PAYMENTS_UNAVAILABLE;
  if (error instanceof Error && error.message && kind !== "OTHER")
    return error.message;
  if (error instanceof Error && error.message) return error.message;
  return FALLBACKS[kind];
}
