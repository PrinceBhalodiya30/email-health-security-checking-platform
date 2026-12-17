"use client";

import Link from "next/link";
import { Card } from "@/components/ui/card";
import { usePricing } from "@/features/billing/api/pricing.api";
import { formatMoney } from "@/features/billing/money";

/**
 * A short "which way do I get this fixed?" cue shown where sellers decide. Prices come from the
 * pricing API so they always match checkout. The full comparison lives in the report plan panel.
 */
export function PlanChoiceStrip() {
  const { pricing } = usePricing();
  return (
    <Card aria-labelledby="plan-choice-title">
      <h2
        id="plan-choice-title"
        className="text-h3 font-semibold text-on-surface"
      >
        Three ways to get this fixed
      </h2>
      <ul className="mt-3 grid gap-3 text-body-sm sm:grid-cols-3">
        <li className="rounded-lg border border-outline-subtle p-3">
          <p className="font-semibold text-on-surface">
            Fix it yourself · Free
          </p>
          <p className="mt-1 text-on-surface-muted">
            Follow the steps above, then scan again to confirm.
          </p>
        </li>
        <li className="rounded-lg border border-outline-subtle p-3">
          <p className="font-semibold text-on-surface">
            Have us fix it · {formatMoney(pricing.doneForYou.amountMinor)} once
          </p>
          <p className="mt-1 text-on-surface-muted">
            Our team makes the agreed DNS changes for one domain.{" "}
            <Link
              href="/dashboard/orders"
              className="font-medium text-primary hover:underline"
            >
              See Done for You
            </Link>
          </p>
        </li>
        <li className="rounded-lg border border-outline-subtle p-3">
          <p className="font-semibold text-on-surface">
            Ongoing monitoring · {formatMoney(pricing.protect.unitAmountMinor)}{" "}
            per domain a month
          </p>
          <p className="mt-1 text-on-surface-muted">
            Alerts if something breaks later.{" "}
            <Link
              href="/dashboard/protected-domains"
              className="font-medium text-primary hover:underline"
            >
              Choose domains to protect
            </Link>
          </p>
        </li>
      </ul>
    </Card>
  );
}
