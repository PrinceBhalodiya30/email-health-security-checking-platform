/**
 * Domain selection for the Protect purchase flow.
 *
 * The selected domain IDs are sent to the backend checkout (stored in Stripe subscription metadata)
 * and also kept in this browser tab (sessionStorage, per workspace) as an immediate fallback across
 * the Stripe redirect. Either way, they are only used AFTER the backend confirms the subscription,
 * to offer a one-click "activate these domains". It is a convenience, never proof of payment or protection.
 */

const keyFor = (workspaceId: string) => `sendora:protect-selection:${workspaceId}`;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function saveProtectSelection(workspaceId: string, domainIds: readonly string[]): void {
  storage()?.setItem(keyFor(workspaceId), JSON.stringify([...new Set(domainIds)]));
}

export function loadProtectSelection(workspaceId: string): string[] {
  const raw = storage()?.getItem(keyFor(workspaceId));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === "string" && v.length > 0);
  } catch {
    return [];
  }
}

export function clearProtectSelection(workspaceId: string): void {
  storage()?.removeItem(keyFor(workspaceId));
}

export interface ProtectSelectionSummary {
  count: number;
  monthlyMinor: number;
  /** Selection is empty or over the workspace limit. */
  valid: boolean;
  /** Human-readable reason when not valid. */
  problem: string | null;
}

export function summariseProtectSelection(
  count: number,
  unitMinor: number,
  maxDomains: number,
): ProtectSelectionSummary {
  const monthlyMinor = count * unitMinor;
  if (count < 1) {
    return { count, monthlyMinor, valid: false, problem: "Select at least one domain to protect." };
  }
  if (count > maxDomains) {
    return {
      count,
      monthlyMinor,
      valid: false,
      problem: `A workspace can protect at most ${maxDomains} domains.`,
    };
  }
  return { count, monthlyMinor, valid: true, problem: null };
}

/** True when the workspace may start a new Protect checkout (no live or pending subscription). */
export function canStartProtectCheckout(
  subscription: { status: string } | null | undefined,
): boolean {
  return (
    !subscription ||
    subscription.status === "CANCELED" ||
    subscription.status === "INCOMPLETE_EXPIRED"
  );
}
