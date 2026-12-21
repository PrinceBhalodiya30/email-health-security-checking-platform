import type {
  SubscriptionStatus,
  WorkspaceEntitlements,
} from "./api/billing.api";

export type DomainProtectionState =
  "MANUAL_ONLY" | "PROTECTED" | "PENDING_ACTIVATION" | "PAUSED" | "UNAVAILABLE";

export const PROTECTION_LABEL: Record<DomainProtectionState, string> = {
  MANUAL_ONLY: "Manual scan only",
  PROTECTED: "Protected and monitored",
  PENDING_ACTIVATION: "Pending activation",
  PAUSED: "Protection paused",
  UNAVAILABLE: "Protection unavailable",
};

export interface DomainMonitoringInput {
  isVerified: boolean;
  /** Monitoring status from GET /domains/:id/monitoring; undefined while loading or failed. */
  monitoring: { enabled: boolean; active: boolean } | undefined;
}

/**
 * Maps backend facts to a display state. It never grants anything: whether Protect is active comes
 * only from `entitlements.tier`, and monitoring facts come from the monitoring API.
 */
export function deriveProtectionState(
  entitlements: WorkspaceEntitlements | undefined,
  d: DomainMonitoringInput,
): DomainProtectionState {
  const enabled = d.monitoring?.enabled === true;
  if (!enabled) return d.isVerified ? "MANUAL_ONLY" : "PENDING_ACTIVATION";
  // A monitor exists. If the workspace is no longer entitled it will not run.
  if (
    !entitlements ||
    entitlements.tier !== "PROTECT" ||
    !entitlements.scheduledMonitoring
  ) {
    return "UNAVAILABLE";
  }
  return d.monitoring?.active ? "PROTECTED" : "PAUSED";
}

export const SUBSCRIPTION_STATUS_LABEL: Record<SubscriptionStatus, string> = {
  INCOMPLETE: "Incomplete",
  INCOMPLETE_EXPIRED: "Expired before payment",
  TRIALING: "Trial",
  ACTIVE: "Active",
  PAST_DUE: "Payment past due",
  UNPAID: "Unpaid",
  PAUSED: "Paused",
  CANCELED: "Cancelled",
};

export type BillingPermission = "MANAGE" | "VIEW" | "NONE";

/** UI hint only; the backend enforces: OWNER manages, ADMIN views, others have no billing access. */
export function billingPermission(role: string | null): BillingPermission {
  if (role === "OWNER") return "MANAGE";
  if (role === "ADMIN") return "VIEW";
  return "NONE";
}

export function formatDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleDateString(undefined, {
        year: "numeric",
        month: "long",
        day: "numeric",
      });
}

/** Plain-language payment health from the backend-confirmed subscription state. */
export function paymentStatusLabel(
  sub: { status: SubscriptionStatus; inGracePeriod: boolean } | null,
): string {
  if (!sub) return "No payment due";
  if (sub.inGracePeriod) return "Payment past due (grace period)";
  switch (sub.status) {
    case "ACTIVE":
    case "TRIALING":
      return "Paid and up to date";
    case "PAST_DUE":
      return "Payment past due";
    case "UNPAID":
      return "Unpaid";
    case "INCOMPLETE":
      return "Awaiting payment confirmation";
    case "INCOMPLETE_EXPIRED":
      return "Payment was not completed";
    case "PAUSED":
      return "Paused";
    case "CANCELED":
      return "Subscription ended";
  }
}
