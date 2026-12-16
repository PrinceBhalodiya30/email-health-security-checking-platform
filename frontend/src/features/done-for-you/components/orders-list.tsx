"use client";

import { ClipboardList } from "lucide-react";
import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { SkeletonRows } from "@/components/ui/skeleton";
import { billingErrorMessage } from "@/features/billing/billing-errors";
import {
  billingPermission,
  formatDate,
} from "@/features/billing/billing-state";
import { formatMoney } from "@/features/billing/money";
import { StatusPill } from "@/features/billing/components/status-pill";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { ORDER_STATUS_LABEL, ORDER_STATUS_TONE } from "../order-labels";
import { useOrders } from "../use-done-for-you";

export function OrdersList() {
  const { activeWorkspace } = useActiveWorkspace();
  const allowed = billingPermission(activeWorkspace?.role ?? null) !== "NONE";
  const orders = useOrders(activeWorkspace?.id, allowed);
  const isOwner = billingPermission(activeWorkspace?.role ?? null) === "MANAGE";

  return (
    <div className="space-y-6">
      <PageHeader
        title="Done for You orders"
        description={
          activeWorkspace
            ? `One-time implementation orders for ${activeWorkspace.name}.`
            : undefined
        }
        actions={
          isOwner ? (
            <Link
              href="/dashboard/orders/new"
              className={getButtonClassName("primary", "md")}
            >
              New order
            </Link>
          ) : undefined
        }
      />
      {!activeWorkspace || orders.isLoading ? (
        <Card>
          <SkeletonRows rows={3} label="Loading orders" />
        </Card>
      ) : !allowed ? (
        <Alert
          variant="info"
          title="Orders are visible to workspace owners and admins"
        >
          Ask your workspace owner for access to Done for You orders.
        </Alert>
      ) : orders.isError ? (
        <Alert variant="error" title="Orders unavailable">
          {billingErrorMessage(orders.error)}
        </Alert>
      ) : (orders.data ?? []).length === 0 ? (
        <Card>
          <EmptyState
            icon={ClipboardList}
            title="No orders yet"
            description="Order Done for You and we will fix a domain's email security for you, then send a completion report."
            action={
              <Link
                href="/done-for-you"
                className={getButtonClassName("primary", "md")}
              >
                See how it works
              </Link>
            }
          />
        </Card>
      ) : (
        <Card padding="none">
          <ul className="divide-y divide-outline-subtle">
            {(orders.data ?? []).map((o) => (
              <li key={o.id}>
                <Link
                  href={`/dashboard/orders/${o.id}`}
                  className="flex flex-wrap items-center justify-between gap-3 p-4 hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <div className="min-w-0">
                    <p className="break-all font-mono text-body-sm font-semibold text-on-surface">
                      {o.domainName ?? "Domain"}
                    </p>
                    <p className="text-caption text-on-surface-muted">
                      Ordered {formatDate(o.createdAt)} ·{" "}
                      {formatMoney(o.amountMinor, o.currency)}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-caption text-on-surface-muted">
                      {o.progress.stage}
                    </span>
                    <StatusPill tone={ORDER_STATUS_TONE[o.status]}>
                      {ORDER_STATUS_LABEL[o.status]}
                    </StatusPill>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
