"use client";

import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input, Textarea } from "@/components/ui/field";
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
import type {
  CompletionReport,
  OrderDetail,
  ScanView,
} from "../api/done-for-you.api";
import {
  ORDER_STATUS_LABEL,
  ORDER_STATUS_TONE,
  isSafeCheckoutUrl,
} from "../order-labels";
import {
  useCancelOrder,
  useConfirmOrderCheckout,
  useOrder,
  useResumeCheckout,
  useUpdateJobDetails,
} from "../use-done-for-you";

type Return = "success" | "canceled" | null;

function useCheckoutReturn(): Return {
  const [state, setState] = useState<Return>(null);
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("checkout");
    setState(v === "success" || v === "canceled" ? v : null);
  }, []);
  return state;
}

function useCheckoutSessionId(): string | null {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("session_id");
    setId(v && /^cs_[A-Za-z0-9_]+$/.test(v) ? v : null);
  }, []);
  return id;
}

/**
 * What to tell the customer after the Stripe redirect. The redirect itself proves nothing: the
 * message follows the order status the backend reports after a verified webhook.
 */
export function CheckoutReturnNotice({
  state,
  order,
  pollExpired,
}: Readonly<{ state: Return; order: OrderDetail; pollExpired: boolean }>) {
  if (state === "canceled" && order.status === "PENDING_PAYMENT") {
    return (
      <Alert variant="info" title="Checkout cancelled">
        Nothing was charged. You can pay for this order whenever you are ready.
      </Alert>
    );
  }
  if (state !== "success") return null;
  if (order.status === "PENDING_PAYMENT") {
    return (
      <Alert variant="info" title="Payment pending">
        {pollExpired
          ? "We have not received confirmation from Stripe yet. Your order starts automatically once payment is confirmed; refresh this page later."
          : "Waiting for Stripe to confirm your payment. This page updates automatically."}
      </Alert>
    );
  }
  if (order.status === "PAYMENT_FAILED") {
    return (
      <Alert variant="error" title="Your payment did not go through">
        Work has not started and this order is not active. You can place a new
        Done for You order from the Orders page, or contact our team if you
        think you were charged.
      </Alert>
    );
  }
  if (order.status === "CANCELLED") return null;
  return (
    <Alert variant="success" title="Payment confirmed">
      Thank you
      {order.domainName ? (
        <>
          {" "}
          for ordering Done for You for{" "}
          <span className="font-mono">{order.domainName}</span>
        </>
      ) : null}
      . We received {formatMoney(order.amountMinor, order.currency)} (one-time)
      and our team will agree the fixes with you and start work. Progress is
      shown below; you do not need Protect for this order.
    </Alert>
  );
}

/** Mounted once the backend reports the order paid: refreshes orders, billing and payments. */
function RefreshAfterPayment() {
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: ["done-for-you"] });
    void qc.invalidateQueries({ queryKey: ["billing"] });
  }, [qc]);
  return null;
}

export function OrderDetailView({ orderId }: Readonly<{ orderId: string }>) {
  const { activeWorkspace } = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id ?? null;
  const isOwner = billingPermission(activeWorkspace?.role ?? null) === "MANAGE";
  const allowed = billingPermission(activeWorkspace?.role ?? null) !== "NONE";
  const checkoutReturn = useCheckoutReturn();
  const sessionId = useCheckoutSessionId();
  // Sync-on-return: confirm once with the backend (which reads Stripe); polling stays as fallback.
  const confirmCheckout = useConfirmOrderCheckout(workspaceId ?? "", orderId);
  const confirmedSession = useRef<string | null>(null);
  useEffect(() => {
    if (checkoutReturn !== "success" || !sessionId || !workspaceId || !isOwner)
      return;
    if (confirmedSession.current === sessionId) return;
    confirmedSession.current = sessionId;
    confirmCheckout.mutate(sessionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per session id
  }, [checkoutReturn, sessionId, workspaceId, isOwner]);
  const [pollExpired, setPollExpired] = useState(false);
  useEffect(() => {
    if (checkoutReturn !== "success") return;
    const t = setTimeout(() => setPollExpired(true), 90_000);
    return () => clearTimeout(t);
  }, [checkoutReturn]);
  const query = useOrder(allowed ? workspaceId : null, orderId, {
    waitingForPayment: checkoutReturn === "success" && !pollExpired,
  });
  const paid =
    query.data !== undefined &&
    query.data.status !== "PENDING_PAYMENT" &&
    query.data.status !== "PAYMENT_FAILED" &&
    query.data.status !== "CANCELLED";

  const header = (
    <PageHeader
      title="Done for You order"
      breadcrumbs={[
        { label: "Orders", href: "/dashboard/orders" },
        { label: "Order" },
      ]}
    />
  );
  if (!activeWorkspace || (allowed && query.isLoading)) {
    return (
      <div className="space-y-4">
        {header}
        <Card>
          <SkeletonRows rows={5} label="Loading order" />
        </Card>
      </div>
    );
  }
  if (!allowed) {
    return (
      <div className="space-y-4">
        {header}
        <Alert
          variant="info"
          title="Orders are visible to workspace owners and admins"
        >
          Ask your workspace owner for access.
        </Alert>
      </div>
    );
  }
  if (query.isError || !query.data) {
    return (
      <div className="space-y-4">
        {header}
        <Alert variant="error" title="Order unavailable">
          {billingErrorMessage(query.error)}
        </Alert>
        <Link
          href="/dashboard/orders"
          className="text-primary underline-offset-2 hover:underline"
        >
          Back to orders
        </Link>
      </div>
    );
  }
  const o = query.data;
  return (
    <div className="space-y-6">
      <PageHeader
        title={o.domainName ?? "Done for You order"}
        mono
        breadcrumbs={[
          { label: "Orders", href: "/dashboard/orders" },
          { label: o.domainName ?? "Order" },
        ]}
        status={
          <StatusPill tone={ORDER_STATUS_TONE[o.status]}>
            {ORDER_STATUS_LABEL[o.status]}
          </StatusPill>
        }
        description={`Ordered ${formatDate(o.createdAt)} · ${formatMoney(o.amountMinor, o.currency)} one-time`}
      />
      {checkoutReturn === "success" && paid && <RefreshAfterPayment />}
      <CheckoutReturnNotice
        state={checkoutReturn}
        order={o}
        pollExpired={pollExpired}
      />
      <StatusBanners order={o} />
      <ProgressCard order={o} />
      {o.status === "PENDING_PAYMENT" && isOwner && workspaceId && (
        <PendingActions workspaceId={workspaceId} order={o} />
      )}
      {o.job &&
        isOwner &&
        workspaceId &&
        ![
          "COMPLETED",
          "CANCELLED",
          "REFUNDED",
          "PARTIALLY_REFUNDED",
        ].includes(o.status) &&
        o.job.status !== "DONE" &&
        o.job.status !== "CANCELED" && (
          <HandoverForm workspaceId={workspaceId} order={o} />
        )}
      <ScanComparison before={o.beforeScan} after={o.afterScan} />
      {(o.agreedFixes.length > 0 || o.fixPlanSteps.length > 0) && (
        <FixesCard order={o} />
      )}
      {o.completionReport && <ReportCard report={o.completionReport} />}
      <PaymentsCard order={o} />
    </div>
  );
}

function StatusBanners({ order }: Readonly<{ order: OrderDetail }>) {
  if (order.status === "REFUNDED") {
    return (
      <Alert variant="info" title="This order was refunded">
        The refund was issued through Stripe. Work on this order has stopped
        unless our team tells you otherwise.
      </Alert>
    );
  }
  if (order.status === "PARTIALLY_REFUNDED") {
    return (
      <Alert variant="info" title="This order was partially refunded">
        See the payments section below for the refunded amount.
      </Alert>
    );
  }
  if (order.status === "CANCELLED") {
    return (
      <Alert variant="info" title="This order was cancelled">
        {order.paidAt
          ? "Contact our team about this order."
          : "Nothing was charged."}
      </Alert>
    );
  }
  if (order.progress.waitingOnCustomer) {
    return (
      <Alert variant="warning" title="We need something from you">
        {order.job?.customerNotes ??
          "Our team is waiting for your reply. Add your DNS provider or notes below."}
      </Alert>
    );
  }
  return null;
}

const STEPS = ["Payment", "Queued", "In progress", "Completed"] as const;

function stepIndex(order: OrderDetail): number {
  switch (order.status) {
    case "PENDING_PAYMENT":
    case "PAYMENT_FAILED":
    case "CANCELLED":
      return -1;
    case "PAID":
      return 1;
    case "IN_PROGRESS":
      return 2;
    case "COMPLETED":
      return 3;
    default:
      return order.job?.status === "DONE"
        ? 3
        : order.job?.status === "QUEUED" || !order.job
          ? 1
          : 2;
  }
}

function ProgressCard({ order }: Readonly<{ order: OrderDetail }>) {
  const idx = stepIndex(order);
  return (
    <Card>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-h3 font-semibold text-on-surface">Progress</h2>
        <p className="text-body-sm text-on-surface-muted">
          {order.progress.stage}
        </p>
      </div>
      <div
        role="progressbar"
        aria-label="Order progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={order.progress.percent}
        className="mt-3 h-2 overflow-hidden rounded-full bg-surface-muted"
      >
        <div
          className="h-full bg-primary transition-[width]"
          style={{ width: `${order.progress.percent}%` }}
        />
      </div>
      <ol className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {STEPS.map((label, i) => (
          <li
            key={label}
            aria-current={i === idx ? "step" : undefined}
            className={
              i <= idx
                ? "text-body-sm font-semibold text-on-surface"
                : "text-body-sm text-on-surface-muted"
            }
          >
            <span aria-hidden="true">{i <= idx ? "● " : "○ "}</span>
            {label}
            {i === 0 && order.paidAt ? (
              <span className="block text-caption font-normal text-on-surface-muted">
                {formatDate(order.paidAt)}
              </span>
            ) : null}
            {i === 3 && order.job?.completedAt ? (
              <span className="block text-caption font-normal text-on-surface-muted">
                {formatDate(order.job.completedAt)}
              </span>
            ) : null}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function PendingActions({
  workspaceId,
  order,
}: Readonly<{ workspaceId: string; order: OrderDetail }>) {
  const resume = useResumeCheckout(workspaceId);
  const cancel = useCancelOrder(workspaceId);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pay = () =>
    resume.mutate(order.id, {
      onSuccess: ({ checkoutUrl }) => {
        if (isSafeCheckoutUrl(checkoutUrl)) window.location.assign(checkoutUrl);
        else
          setError(
            "The payment provider returned an invalid checkout address.",
          );
      },
      onError: (e) => setError(billingErrorMessage(e)),
    });
  return (
    <Card>
      <h2 className="text-h3 font-semibold text-on-surface">
        Complete your payment
      </h2>
      <p className="mt-1 text-body-sm text-on-surface-muted">
        {formatMoney(order.amountMinor, order.currency)} one-time. Work starts
        after Stripe confirms the payment.
      </p>
      {error && (
        <Alert variant="error" className="mt-3">
          {error}
        </Alert>
      )}
      <div className="mt-4 flex flex-wrap gap-3">
        <Button
          onClick={pay}
          loading={resume.isPending}
          disabled={cancel.isPending}
        >
          Pay now
        </Button>
        <Button
          variant="ghost"
          onClick={() => setConfirmCancel(true)}
          disabled={resume.isPending || cancel.isPending}
        >
          Cancel order
        </Button>
      </div>
      <ConfirmDialog
        open={confirmCancel}
        title="Cancel this order?"
        description="Nothing has been charged. You can place a new order later."
        confirmLabel="Cancel order"
        variant="danger"
        isPending={cancel.isPending}
        onCancel={() => setConfirmCancel(false)}
        onConfirm={() =>
          cancel.mutate(order.id, {
            onSuccess: () => setConfirmCancel(false),
            onError: (e) => {
              setError(billingErrorMessage(e));
              setConfirmCancel(false);
            },
          })
        }
      />
    </Card>
  );
}

function HandoverForm({
  workspaceId,
  order,
}: Readonly<{ workspaceId: string; order: OrderDetail }>) {
  const [dnsHost, setDnsHost] = useState(order.job?.dnsHost ?? "");
  const [notes, setNotes] = useState(order.job?.customerNotes ?? "");
  const [msg, setMsg] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const save = useUpdateJobDetails(workspaceId, order.id);
  return (
    <Card>
      <h2 className="text-h3 font-semibold text-on-surface">
        Details for our team
      </h2>
      <Alert variant="warning" className="mt-3">
        Never enter passwords, API tokens or recovery codes here. Our team will
        tell you how to share access safely.
      </Alert>
      <form
        className="mt-4 space-y-3"
        onSubmit={(ev) => {
          ev.preventDefault();
          setMsg(null);
          save.mutate(
            { dnsHost: dnsHost.trim(), customerNotes: notes.trim() },
            {
              onSuccess: () =>
                setMsg({
                  kind: "success",
                  text: "Saved. Our team can see your update.",
                }),
              onError: (e) =>
                setMsg({ kind: "error", text: billingErrorMessage(e) }),
            },
          );
        }}
      >
        <div className="max-w-sm">
          <label
            htmlFor="dfy-dns-host"
            className="block text-caption font-semibold text-on-surface-subtle"
          >
            Where is your DNS hosted?
          </label>
          <Input
            id="dfy-dns-host"
            value={dnsHost}
            maxLength={120}
            onChange={(e) => setDnsHost(e.target.value)}
            placeholder="e.g. Cloudflare, GoDaddy"
          />
        </div>
        <div>
          <label
            htmlFor="dfy-notes"
            className="block text-caption font-semibold text-on-surface-subtle"
          >
            Notes for the team
          </label>
          <Textarea
            id="dfy-notes"
            value={notes}
            maxLength={2000}
            rows={3}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>
        {msg && <Alert variant={msg.kind}>{msg.text}</Alert>}
        <Button type="submit" variant="secondary" loading={save.isPending}>
          Save details
        </Button>
      </form>
    </Card>
  );
}

function ScanBox({
  title,
  scan,
}: Readonly<{ title: string; scan: ScanView | null }>) {
  return (
    <div className="rounded-lg bg-surface-subtle p-4">
      <p className="text-caption text-on-surface-muted">{title}</p>
      {scan ? (
        <>
          <p className="mt-1 text-h3 font-bold text-on-surface">
            {scan.score ?? "–"}
            {scan.grade ? (
              <span className="ml-2 text-body font-semibold text-on-surface-muted">
                Grade {scan.grade}
              </span>
            ) : null}
          </p>
          <p className="text-caption text-on-surface-muted">
            {formatDate(scan.completedAt) ?? "Date unavailable"}
          </p>
          <Link
            href={`/dashboard/scans/${scan.id}`}
            className="mt-1 inline-block text-body-sm text-primary underline-offset-2 hover:underline"
          >
            View full scan report
          </Link>
        </>
      ) : (
        <p className="mt-1 text-body-sm text-on-surface-muted">
          Not recorded yet
        </p>
      )}
    </div>
  );
}

function ScanComparison({
  before,
  after,
}: Readonly<{ before: ScanView | null; after: ScanView | null }>) {
  if (!before && !after) return null;
  return (
    <Card>
      <h2 className="text-h3 font-semibold text-on-surface">
        Before and after
      </h2>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <ScanBox title="Before our work" scan={before} />
        <ScanBox title="After our work" scan={after} />
      </div>
    </Card>
  );
}

function FixesCard({ order }: Readonly<{ order: OrderDetail }>) {
  return (
    <Card>
      <h2 className="text-h3 font-semibold text-on-surface">Agreed fixes</h2>
      {order.agreedFixes.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-body-sm text-on-surface-subtle">
          {order.agreedFixes.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
      {order.fixPlanSteps.length > 0 && (
        <>
          <p className="mt-3 text-caption font-semibold text-on-surface-muted">
            From your fix plan
          </p>
          <ol className="mt-1 list-decimal space-y-1 pl-5 text-body-sm text-on-surface-subtle">
            {order.fixPlanSteps.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ol>
        </>
      )}
    </Card>
  );
}

function ReportCard({ report }: Readonly<{ report: CompletionReport }>) {
  return (
    <Card>
      <h2 className="text-h3 font-semibold text-on-surface">
        Completion report
      </h2>
      <p className="mt-1 text-caption text-on-surface-muted">
        Generated {formatDate(report.generatedAt)}
      </p>
      <p className="mt-3 text-body text-on-surface">{report.summary}</p>
      {report.teamNotes && (
        <p className="mt-3 text-body-sm text-on-surface-subtle">
          <span className="font-semibold">Notes from our team: </span>
          {report.teamNotes}
        </p>
      )}
      {report.agreedFixes.length > 0 && (
        <ul className="mt-3 list-disc space-y-1 pl-5 text-body-sm text-on-surface-subtle">
          {report.agreedFixes.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function PaymentsCard({ order }: Readonly<{ order: OrderDetail }>) {
  if (order.payments.length === 0) return null;
  return (
    <Card padding="none">
      <h2 className="p-4 pb-0 text-h3 font-semibold text-on-surface">
        Payments
      </h2>
      <ul className="mt-2 divide-y divide-outline-subtle">
        {order.payments.map((p) => (
          <li
            key={p.id}
            className="flex flex-wrap items-center justify-between gap-3 p-4 text-body-sm"
          >
            <span>
              {formatDate(p.createdAt)} ·{" "}
              {p.kind === "REFUND"
                ? "Refund"
                : p.status === "FAILED"
                  ? "Failed payment"
                  : "Payment"}
            </span>
            <span className="flex items-center gap-3">
              <span className="font-semibold">
                {p.kind === "REFUND" ? "−" : ""}
                {formatMoney(p.amountMinor, p.currency)}
              </span>
              {p.receiptUrl && (
                <a
                  href={p.receiptUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary underline-offset-2 hover:underline"
                >
                  Receipt
                </a>
              )}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
