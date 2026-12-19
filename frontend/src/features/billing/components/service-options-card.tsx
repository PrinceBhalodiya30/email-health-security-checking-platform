"use client";

import { ClipboardList, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DONE_FOR_YOU_SUMMARY,
  PROTECT_SUMMARY,
} from "@/features/reports/utils/plan-copy";
import { useOrders } from "@/features/done-for-you/use-done-for-you";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { usePricing } from "../api/pricing.api";
import { formatMoney } from "../money";
import { useEntitlements } from "../use-billing";

/**
 * Upgrade/service options for workspaces on the Free tier. Shown only once the backend confirms the
 * tier is FREE (never while loading), and only to roles that can act on it. Prices come from the
 * pricing API so they stay consistent with checkout.
 */
export function ServiceOptionsCard({
  verifiedDomainIds,
}: Readonly<{
  /**
   * Every verified domain of the workspace, when the full list is known. The Done for You offer is
   * hidden only once each of them already has a paid, running or finished order. Omit it (or pass
   * a partial list) and the offer is always shown.
   */
  verifiedDomainIds?: readonly string[];
}> = {}) {
  const { activeWorkspace, canManageWorkspace } = useActiveWorkspace();
  const entitlements = useEntitlements(activeWorkspace?.id);
  const { pricing } = usePricing();
  const orders = useOrders(activeWorkspace?.id, canManageWorkspace);

  // Done for You is sold per domain: stop offering it only when every verified domain is covered.
  const coveredDomainIds = new Set(
    (orders.data ?? [])
      .filter(
        (order) =>
          order.status === "PAID" ||
          order.status === "IN_PROGRESS" ||
          order.status === "COMPLETED",
      )
      .map((order) => order.domainId),
  );
  const hasDoneForYou =
    Boolean(verifiedDomainIds?.length) &&
    (verifiedDomainIds ?? []).every((id) => coveredDomainIds.has(id));

  // Wait for the orders lookup so the Done for You card does not flash for existing customers.
  if (!canManageWorkspace || entitlements.data?.tier !== "FREE" || orders.isPending) return null;

  return (
    <Card aria-labelledby="service-options-title">
      <details>
      <summary className="cursor-pointer text-body font-semibold text-on-surface">
        <span id="service-options-title">Go further when you are ready</span>
      </summary>
      <p className="mb-4 mt-1 text-body-sm text-on-surface-muted">
        Manual scans, reports and the Fix Wizard stay free. These add ongoing protection or hands-on help.
      </p>
      <div className={hasDoneForYou ? "grid gap-4" : "grid gap-4 sm:grid-cols-2"}>
        <div className="rounded-lg border border-outline-subtle p-4">
          <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
          <h3 className="mt-2 text-body font-semibold text-on-surface">Protect</h3>
          <p className="text-body-sm text-on-surface-muted">
            {PROTECT_SUMMARY}{" "}
            {formatMoney(pricing.protect.unitAmountMinor)} per protected domain per month.
          </p>
          <Link
            href="/dashboard/protected-domains"
            className={getButtonClassName("secondary", "sm", "mt-3")}
          >
            Choose domains to protect
          </Link>
        </div>
        {!hasDoneForYou && (
        <div className="rounded-lg border border-outline-subtle p-4">
          <ClipboardList className="h-5 w-5 text-primary" aria-hidden="true" />
          <h3 className="mt-2 text-body font-semibold text-on-surface">Done for You</h3>
          <p className="text-body-sm text-on-surface-muted">
            {DONE_FOR_YOU_SUMMARY} {formatMoney(pricing.doneForYou.amountMinor)} one-time per domain, no
            subscription needed.
          </p>
          <Link href="/dashboard/orders" className={getButtonClassName("secondary", "sm", "mt-3")}>
            See Done for You
          </Link>
        </div>
        )}
      </div>
      </details>
    </Card>
  );
}
