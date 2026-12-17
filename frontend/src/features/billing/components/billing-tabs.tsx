"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils/cn";

const TABS = [
  { href: "/dashboard/billing", label: "Plan", exact: true },
  { href: "/dashboard/protected-domains", label: "Protected domains" },
  { href: "/dashboard/billing/payments", label: "Payment history" },
  { href: "/dashboard/pricing", label: "Plans & pricing" },
] as const;

/** Sub-navigation shared by the billing pages so the sidebar needs a single Billing entry. */
export function BillingTabs() {
  const pathname = (usePathname() ?? "").replace(/\/$/, "");
  return (
    <nav aria-label="Billing sections" className="flex flex-wrap gap-1 border-b border-outline-subtle">
      {TABS.map((tab) => {
        const active =
          "exact" in tab && tab.exact ? pathname === tab.href : pathname === tab.href || pathname.startsWith(`${tab.href}/`);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "-mb-px inline-flex min-h-[44px] items-center border-b-2 px-3 py-2 text-body-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
              active
                ? "border-primary text-primary"
                : "border-transparent text-on-surface-muted hover:text-on-surface",
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
