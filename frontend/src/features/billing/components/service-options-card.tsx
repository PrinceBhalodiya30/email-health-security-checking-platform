"use client";

import { ClipboardList, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { getButtonClassName } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import {
  DONE_FOR_YOU_SUMMARY,
  PROTECT_SUMMARY,
} from "@/features/reports/utils/plan-copy";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { usePricing } from "../api/pricing.api";
import { formatMoney } from "../money";
import { useEntitlements } from "../use-billing";

/**
 * Upgrade/service options for workspaces on the Free tier. Shown only once the backend confirms the
 * tier is FREE (never while loading), and only to roles that can act on it. Prices come from the
 * pricing API so they stay consistent with checkout.
 */
export function ServiceOptionsCard() {
  const { activeWorkspace, canManageWorkspace } = useActiveWorkspace();
  const entitlements = useEntitlements(activeWorkspace?.id);
  const { pricing } = usePricing();

  if (!canManageWorkspace || entitlements.data?.tier !== "FREE") return null;

  return (
    <Card aria-labelledby="service-options-title">
      <CardHeader
        title={<span id="service-options-title">Go further when you are ready</span>}
        description="Manual scans, reports and the Fix Wizard stay free. These add ongoing protection or hands-on help."
      />
      <div className="grid gap-4 sm:grid-cols-2">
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
      </div>
    </Card>
  );
}
