"use client";

import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { ORDER_STATUS_LABEL, ORDER_STATUS_TONE } from "@/features/done-for-you/order-labels";
import { useOrders } from "@/features/done-for-you/use-done-for-you";
import type { CustomerOrderStatus, OrderSummary } from "@/features/done-for-you/api/done-for-you.api";
import { useAuthSession } from "@/features/auth/use-auth";
import { useMonitoringSummary } from "@/features/domains/use-monitoring-summary";
import { formatNextScan } from "@/lib/monitoring/format-next-scan";
import { useUnreadAlertCount } from "@/features/notifications/use-unread-alerts";
import { billingNavStatus } from "@/features/workspaces/nav-access";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { billingPermission } from "../billing-state";
import { useEntitlements } from "../use-billing";
import { StatusPill } from "./status-pill";

/** Orders that still need attention from the customer or the team; finished ones live in Orders. */
const OPEN_ORDER_STATUSES: ReadonlySet<CustomerOrderStatus> = new Set([
  "PENDING_PAYMENT",
  "PAYMENT_FAILED",
  "PAID",
  "IN_PROGRESS",
]);

const RECENT_DAYS = 30;
const MAX_RECENT = 2;

/** Finished orders from the last 30 days, newest first, so the Overview does not fill up over time. */
export function recentlyCompleted(
  orders: readonly OrderSummary[],
  now: number = Date.now(),
): OrderSummary[] {
  const cutoff = now - RECENT_DAYS * 24 * 60 * 60 * 1000;
  return orders
    .filter((o) => o.status === "COMPLETED")
    .filter((o) => Date.parse(o.paidAt ?? o.createdAt) >= cutoff)
    .sort((a, b) => Date.parse(b.paidAt ?? b.createdAt) - Date.parse(a.paidAt ?? a.createdAt))
    .slice(0, MAX_RECENT);
}

/**
 * What the customer has bought and what is in flight, on the Overview. Everything comes from the
 * backend (entitlements and orders); nothing is shown as active on the strength of a redirect.
 * Only workspace owners and admins can see billing and orders, so others see nothing here.
 */
export function OverviewPlanStatus() {
  const { activeWorkspace, role } = useActiveWorkspace();
  const allowed = billingPermission(role) !== "NONE";
  const entitlements = useEntitlements(allowed ? activeWorkspace?.id : null).data;
  const orders = useOrders(activeWorkspace?.id, allowed);
  const { data: user } = useAuthSession();
  const unreadAlerts = useUnreadAlertCount(allowed ? user?.id : undefined).data?.unreadCount ?? 0;
  const protectOn = entitlements?.tier === "PROTECT";
  const monitoring = useMonitoringSummary(activeWorkspace?.id, allowed && protectOn).data;
  if (!allowed) return null;

  const open = (orders.data ?? []).filter((o) => OPEN_ORDER_STATUSES.has(o.status));
  const sub = entitlements?.subscription ?? null;
  const completed = recentlyCompleted(orders.data ?? []);
  const waiting = open.filter((o) => o.progress.waitingOnCustomer).length;
  const problem = entitlements ? billingNavStatus({ entitlements }) : null;
  const protectActive = entitlements?.tier === "PROTECT";

  if (!protectActive && !problem && open.length === 0 && completed.length === 0) return null;

  return (
    <div className="space-y-3">
      {problem === "Payment due" && (
        <Alert
          variant="warning"
          title="Your Protect payment needs attention"
          action={
            <Link href="/dashboard/billing" className="text-body-sm font-semibold underline">
              Open billing
            </Link>
          }
        >
          Update the payment method to keep monitoring, DMARC processing and alerts running.
        </Alert>
      )}
      {problem === "Pending" && (
        <Alert variant="info" title="Protect payment pending">
          It turns on as soon as the payment provider confirms the payment.
        </Alert>
      )}
      {protectActive && sub && (
        <Card className="flex flex-wrap items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-body text-on-surface">
            <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
            <span>
              <span className="font-semibold">Protect is active</span> for {sub.quantity} domain
              {sub.quantity === 1 ? "" : "s"}.
            </span>
          </p>
          {monitoring && (
            <span className="w-full text-body-sm text-on-surface-muted">
              {monitoring.activeDomains} of {monitoring.monitoredDomains} monitored domain
              {monitoring.monitoredDomains === 1 ? " is" : "s are"} being checked
              {monitoring.nextCheckAt ? ` · Next check ${formatNextScan(monitoring.nextCheckAt)}` : ""}
              {monitoring.needsAttentionDomains > 0
                ? ` · ${monitoring.needsAttentionDomains} need${monitoring.needsAttentionDomains === 1 ? "s" : ""} attention`
                : ""}
            </span>
          )}
          <span className="text-body-sm text-on-surface-muted">
            {unreadAlerts > 0
              ? `${unreadAlerts} unread security alert${unreadAlerts === 1 ? "" : "s"}`
              : "No unread security alerts"}
          </span>
          <span className="flex gap-4 text-body-sm font-semibold">
            <Link href="/dashboard/notifications" className="text-primary hover:underline">
              View alerts
            </Link>
            <Link href="/dashboard/protected-domains" className="text-primary hover:underline">
              Manage protected domains
            </Link>
          </span>
        </Card>
      )}
      {waiting > 0 && (
        <Alert variant="warning" title="Done for You needs your input">
          {waiting === 1 ? "One order is" : `${waiting} orders are`} waiting on you. Open the
          order below to reply so our team can continue.
        </Alert>
      )}
      {open.length > 0 && (
        <Card aria-labelledby="overview-orders-title">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="overview-orders-title" className="text-h3 font-semibold text-on-surface">
              Done for You in progress
            </h2>
            <Link href="/dashboard/orders" className="text-body-sm font-semibold text-primary hover:underline">
              All orders
            </Link>
          </div>
          <ul className="mt-2 divide-y divide-outline-subtle">
            {open.map((o) => (
              <li key={o.id}>
                <Link
                  href={`/dashboard/orders/${o.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block break-all font-mono text-body-sm font-semibold text-on-surface">
                      {o.domainName ?? "Domain"}
                    </span>
                    <span className="block text-caption text-on-surface-muted">
                      {o.status === "PENDING_PAYMENT"
                        ? "Not started: complete payment to begin"
                        : o.status === "PAYMENT_FAILED"
                          ? "Not started: the payment did not go through"
                          : o.progress.stage}
                    </span>
                    {(o.status === "PAID" || o.status === "IN_PROGRESS") && (
                      <span
                        role="progressbar"
                        aria-label={`Progress for ${o.domainName ?? "order"}`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.min(100, Math.max(0, o.progress.percent))}
                        className="mt-1.5 block h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-surface-muted"
                      >
                        <span
                          className="block h-full rounded-full bg-primary"
                          style={{ width: `${Math.min(100, Math.max(0, o.progress.percent))}%` }}
                        />
                      </span>
                    )}
                    {o.progress.waitingOnCustomer && (
                      <span className="mt-1 block text-caption font-semibold text-on-warn-container">
                        We need a reply from you
                      </span>
                    )}
                  </span>
                  <StatusPill tone={ORDER_STATUS_TONE[o.status]}>{ORDER_STATUS_LABEL[o.status]}</StatusPill>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {completed.length > 0 && (
        <Card aria-labelledby="overview-completed-title">
          <h2 id="overview-completed-title" className="text-h3 font-semibold text-on-surface">
            Recently completed
          </h2>
          <ul className="mt-2 divide-y divide-outline-subtle">
            {completed.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <span className="min-w-0">
                  <span className="block break-all font-mono text-body-sm font-semibold text-on-surface">
                    {o.domainName ?? "Domain"}
                  </span>
                  <span className="block text-caption text-on-surface-muted">
                    Your before-and-after results and completion report are ready.
                  </span>
                </span>
                <Link
                  href={`/dashboard/orders/${o.id}`}
                  className="text-body-sm font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  View completion report
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
