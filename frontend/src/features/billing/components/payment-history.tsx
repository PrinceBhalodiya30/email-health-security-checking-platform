"use client";

import { Receipt } from "lucide-react";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { SkeletonRows } from "@/components/ui/skeleton";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import type { InvoiceRecord, PaymentRecord } from "../api/billing.api";
import { billingErrorMessage } from "../billing-errors";
import { billingPermission, formatDate } from "../billing-state";
import { formatMoney } from "../money";
import { isSafeCheckoutUrl } from "../safe-url";
import { useInvoices, usePayments } from "../use-billing";
import { StatusPill, type PillTone } from "./status-pill";

export function describePayment(
  p: Pick<PaymentRecord, "kind" | "orderId" | "domainName">,
): string {
  if (p.kind === "REFUND")
    return p.orderId
      ? `Refund: Done for You${p.domainName ? ` (${p.domainName})` : ""}`
      : "Refund: Protect subscription";
  if (p.orderId)
    return `Done for You${p.domainName ? `: ${p.domainName}` : ""}`;
  return "Protect subscription";
}

export function paymentStatus(p: Pick<PaymentRecord, "kind" | "status">): {
  label: string;
  tone: PillTone;
} {
  if (p.kind === "REFUND") return { label: "Refunded", tone: "neutral" };
  switch (p.status) {
    case "SUCCEEDED":
      return { label: "Paid", tone: "success" };
    case "FAILED":
      return { label: "Failed", tone: "danger" };
    case "REFUNDED":
      return { label: "Refunded", tone: "neutral" };
    case "PARTIALLY_REFUNDED":
      return { label: "Partially refunded", tone: "warning" };
  }
}

const paymentColumns: DataTableColumn<PaymentRecord>[] = [
  {
    id: "date",
    header: "Date",
    className: "whitespace-nowrap",
    cell: (p) => formatDate(p.createdAt),
  },
  { id: "for", header: "For", primary: true, cell: (p) => describePayment(p) },
  {
    id: "amount",
    header: "Amount",
    align: "right",
    className: "whitespace-nowrap font-semibold",
    cell: (p) => (
      <>
        {p.kind === "REFUND" ? "−" : ""}
        {formatMoney(p.amountMinor, p.currency)}
        <span className="ml-1 text-caption font-normal text-on-surface-muted">
          {p.currency}
        </span>
      </>
    ),
  },
  {
    id: "status",
    header: "Status",
    cell: (p) => {
      const st = paymentStatus(p);
      return <StatusPill tone={st.tone}>{st.label}</StatusPill>;
    },
  },
  {
    id: "receipt",
    header: "Receipt",
    cell: (p) =>
      isSafeCheckoutUrl(p.receiptUrl) ? (
        <a
          href={p.receiptUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline-offset-2 hover:underline"
        >
          View receipt
        </a>
      ) : (
        <span className="text-on-surface-muted">None</span>
      ),
  },
];

export function PaymentHistory() {
  const { activeWorkspace } = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id ?? null;
  const permission = billingPermission(activeWorkspace?.role ?? null);
  const allowed = permission !== "NONE";
  const [pagination, setPagination] = useState<{
    workspaceId: string | null;
    cursors: string[];
    pages: PaymentRecord[];
  }>({ workspaceId, cursors: [], pages: [] });
  const activePagination =
    pagination.workspaceId === workspaceId
      ? pagination
      : { workspaceId, cursors: [], pages: [] };
  const current = activePagination.cursors[activePagination.cursors.length - 1];
  const payments = usePayments(workspaceId, current, allowed);
  const invoices = useInvoices(workspaceId, allowed);

  const items = [...activePagination.pages, ...(payments.data?.items ?? [])];
  const next = payments.data?.nextCursor ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Payment history"
        description={
          activeWorkspace
            ? `Payments, refunds and invoices for ${activeWorkspace.name}.`
            : undefined
        }
      />
      {!activeWorkspace ? (
        <Card>
          <SkeletonRows rows={3} label="Loading workspace" />
        </Card>
      ) : !allowed ? (
        <Alert variant="info" title="Billing is managed by the workspace owner">
          Payment history is visible to workspace owners and admins.
        </Alert>
      ) : (
        <>
          <Card padding="none">
            <h2 className="p-4 pb-0 text-h3 font-semibold text-on-surface">
              Payments and refunds
            </h2>
            {payments.isLoading ? (
              <div className="p-4">
                <SkeletonRows rows={4} label="Loading payments" />
              </div>
            ) : payments.isError ? (
              <div className="p-4">
                <Alert variant="error">
                  {billingErrorMessage(payments.error)}
                </Alert>
              </div>
            ) : items.length === 0 ? (
              <EmptyState
                icon={Receipt}
                title="No payments yet"
                description="Payments for Protect and Done for You will appear here once they are confirmed."
              />
            ) : (
              <DataTable
                caption="Payment history"
                columns={paymentColumns}
                rows={items}
                getRowKey={(p) => p.id}
              />
            )}
            {next && (
              <div className="border-t border-outline-subtle p-3">
                <Button
                  variant="secondary"
                  size="sm"
                  loading={payments.isFetching}
                  onClick={() => {
                    setPagination({
                      workspaceId,
                      pages: items,
                      cursors: [...activePagination.cursors, next],
                    });
                  }}
                >
                  Load more
                </Button>
              </div>
            )}
          </Card>

          <InvoiceList query={invoices} />
        </>
      )}
    </div>
  );
}

function InvoiceList({
  query,
}: Readonly<{ query: ReturnType<typeof useInvoices> }>) {
  const invoices: InvoiceRecord[] = query.data ?? [];
  return (
    <Card padding="none">
      <h2 className="p-4 pb-0 text-h3 font-semibold text-on-surface">
        Invoices
      </h2>
      <p className="px-4 pt-1 text-body-sm text-on-surface-muted">
        Issued by Stripe for your Protect subscription.
      </p>
      {query.isLoading ? (
        <div className="p-4">
          <SkeletonRows rows={3} label="Loading invoices" />
        </div>
      ) : query.isError ? (
        <div className="p-4">
          <Alert variant="error">{billingErrorMessage(query.error)}</Alert>
        </div>
      ) : invoices.length === 0 ? (
        <EmptyState
          title="No invoices yet"
          description="Invoices appear here after a Protect subscription bills."
        />
      ) : (
        <ul className="mt-2 divide-y divide-outline-subtle">
          {invoices.map((inv) => (
            <li
              key={inv.id}
              className="flex flex-wrap items-center justify-between gap-3 p-4"
            >
              <div>
                <p className="font-semibold text-on-surface">
                  {inv.number ?? "Invoice"}
                </p>
                <p className="text-caption text-on-surface-muted">
                  {formatDate(inv.createdAt)} ·{" "}
                  {formatMoney(inv.amountDueMinor, inv.currency)} ·{" "}
                  {inv.status ?? "unknown"}
                </p>
              </div>
              <div className="flex gap-3 text-body-sm">
                {isSafeCheckoutUrl(inv.hostedInvoiceUrl) && (
                  <a
                    href={inv.hostedInvoiceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary underline-offset-2 hover:underline"
                  >
                    View invoice
                  </a>
                )}
                {isSafeCheckoutUrl(inv.invoicePdfUrl) && (
                  <a
                    href={inv.invoicePdfUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary underline-offset-2 hover:underline"
                  >
                    Download PDF
                  </a>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
