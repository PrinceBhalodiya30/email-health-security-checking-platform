"use client";

import { useQueryClient } from "@tanstack/react-query";
import { ClipboardList } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button, getButtonClassName } from "@/components/ui/button";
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
import { fetchOrders, type OrderSummary } from "../api/done-for-you.api";
import { useOrders } from "../use-done-for-you";

const PAGE_SIZE = 100;

export function OrdersList() {
  const { activeWorkspace } = useActiveWorkspace();
  const allowed = billingPermission(activeWorkspace?.role ?? null) !== "NONE";
  const orders = useOrders(activeWorkspace?.id, allowed);
  const isOwner = billingPermission(activeWorkspace?.role ?? null) === "MANAGE";
  const qc = useQueryClient();
  // Older pages are appended in local state; the first page keeps its normal query.
  const [older, setOlder] = useState<OrderSummary[]>([]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [noMore, setNoMore] = useState(false);
  const all = [...(orders.data ?? []), ...older];
  const mayHaveMore =
    !noMore && (orders.data ?? []).length >= PAGE_SIZE && Boolean(all.length);
  const loadOlder = async () => {
    if (!activeWorkspace || all.length === 0) return;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const page = await qc.fetchQuery({
        queryKey: [
          "done-for-you",
          activeWorkspace.id,
          "orders",
          "before",
          all[all.length - 1].createdAt,
        ],
        queryFn: () =>
          fetchOrders(activeWorkspace.id, all[all.length - 1].createdAt),
        staleTime: 0,
      });
      setOlder((prev) => [...prev, ...page]);
      if (page.length < PAGE_SIZE) setNoMore(true);
    } catch (e) {
      setOlderError(billingErrorMessage(e));
    } finally {
      setLoadingOlder(false);
    }
  };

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
            {all.map((o) => (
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
          {mayHaveMore && (
            <div className="border-t border-outline-subtle p-3 text-center">
              <Button
                variant="secondary"
                size="sm"
                loading={loadingOlder}
                onClick={() => void loadOlder()}
              >
                Load older orders
              </Button>
              {olderError && (
                <p role="alert" className="mt-2 text-body-sm text-error">
                  {olderError}
                </p>
              )}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
