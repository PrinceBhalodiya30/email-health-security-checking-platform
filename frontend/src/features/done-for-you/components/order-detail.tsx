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
import { CHECK_METADATA_BY_TYPE } from "@/lib/constants/checks";
import { humanizeEnum } from "@/features/notifications/alert-labels";
import { StatusPill } from "@/features/billing/components/status-pill";
import { CloudflareCard } from "@/features/pro/components/cloudflare-card";
import {
  FixProposalsCard,
  PendingFixesBanner,
  RequestHelpCard,
} from "@/features/pro/components/fix-proposals";
import { DownloadButton } from "@/features/reports/components/download-button";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { platformLabel } from "../platform-options";
import { getQuoteContactEmail } from "./quote-contact";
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
  useApproveAgreedFixes,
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
    setId(v && /^cs_\w+$/.test(v) ? v : null);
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
  if (order.status === "CANCELLED" || order.status === "REFUNDED") return null;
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
      . We received {formatMoney(order.amountMinor, order.currency)} (one-time),
      and your order is now active. See “What happens next” below. You do not
      need Protect for this order.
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
      {confirmCheckout.isError && (
        <Alert variant="error">
          {billingErrorMessage(confirmCheckout.error)}
        </Alert>
      )}
      <CheckoutReturnNotice
        state={checkoutReturn}
        order={o}
        pollExpired={pollExpired}
      />
      <StatusBanners order={o} />
      <ProgressCard order={o} />
      <NextStepsCard order={o} />
      {o.status === "PENDING_PAYMENT" && isOwner && workspaceId && (
        <PendingActions workspaceId={workspaceId} order={o} />
      )}
      {o.job &&
        isOwner &&
        workspaceId &&
        !["COMPLETED", "CANCELLED", "REFUNDED", "PARTIALLY_REFUNDED"].includes(
          o.status,
        ) &&
        o.job.status !== "DONE" &&
        o.job.status !== "CANCELED" && (
          <HandoverForm workspaceId={workspaceId} order={o} />
        )}
      {o.job &&
        o.domainId &&
        workspaceId &&
        ![
          "PENDING_PAYMENT",
          "PAYMENT_FAILED",
          "COMPLETED",
          "CANCELLED",
          "REFUNDED",
          "PARTIALLY_REFUNDED",
        ].includes(o.status) &&
        o.job.status !== "DONE" &&
        o.job.status !== "CANCELED" && (
          <section
            aria-label="Cloudflare DNS access"
            className="space-y-4"
            data-testid="dfy-cloudflare-section"
          >
            <PendingFixesBanner
              workspaceId={workspaceId}
              canDecide={isOwner}
              domainId={o.domainId}
            />
            {isOwner && (
              <>
                <CloudflareCard
                  workspaceId={workspaceId}
                  domainId={o.domainId}
                  canManage={isOwner}
                />
                <RequestHelpCard
                  workspaceId={workspaceId}
                  domainId={o.domainId}
                />
                <FixProposalsCard
                  workspaceId={workspaceId}
                  canDecide={isOwner}
                  hideProposed
                />
              </>
            )}
          </section>
        )}
      <ScanComparison before={o.beforeScan} after={o.afterScan} />
      {(o.agreedFixes.length > 0 || o.fixPlanSteps.length > 0) && (
        <FixesCard
          order={o}
          workspaceId={workspaceId ?? ""}
          isOwner={isOwner}
        />
      )}
      {o.completionReport && workspaceId && (
        <ReportCard
          report={o.completionReport}
          pdfPath={`/workspaces/${encodeURIComponent(workspaceId)}/done-for-you/orders/${encodeURIComponent(orderId)}/handover.pdf`}
          domain={o.completionReport.domain}
        />
      )}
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
        {order.job?.teamNotes ??
          "Our team is waiting for your reply. Tell us where you bought your domain, or add a note, below."}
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
    default: {
      if (order.job?.status === "DONE") return 3;
      if (order.job?.status === "QUEUED" || !order.job) return 1;
      return 2;
    }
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
      <progress
        aria-label="Order progress"
        value={order.progress.percent}
        max={100}
        className="mt-3 block h-2 w-full overflow-hidden rounded-full bg-surface-muted accent-primary [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-surface-muted [&::-webkit-progress-value]:bg-primary"
      />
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
      {order.lastPaymentFailed && (
        <Alert
          variant="warning"
          title="Your last payment attempt failed"
          className="mt-3"
        >
          Nothing was taken for that attempt. You can try again with the same or
          a different card; this order is still open.
        </Alert>
      )}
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

const DNS_PROVIDERS = [
  "Cloudflare",
  "GoDaddy",
  "Namecheap",
  "Shopify",
  "AWS Route 53",
  "Google / Squarespace",
  "Not sure",
] as const;

/** Post-payment guide: what the customer does now versus what our team handles. Hidden once done. */
function NextStepsCard({ order }: Readonly<{ order: OrderDetail }>) {
  if (order.status !== "PAID" && order.status !== "IN_PROGRESS") return null;
  const dnsHost = order.job?.dnsHost?.trim() ?? "";
  const steps: {
    title: string;
    body: string;
    badge: { text: string; done: boolean } | null;
    done: boolean;
  }[] = [
    {
      title: "Order and domain confirmed",
      body: "Payment received. Nothing more to do for this step.",
      badge: { text: "Done", done: true },
      done: true,
    },
    {
      title: "Tell us where you bought your domain",
      body: "Optional, but it speeds things up. If you are not sure, choose \u201cNot sure\u201d below and our team will help work it out.",
      badge: dnsHost
        ? { text: "Submitted", done: true }
        : { text: "Recommended \u00b7 1 min", done: false },
      done: Boolean(dnsHost),
    },
    {
      title: "Our team reviews and emails you",
      body: "We review your scan, confirm the fix plan and send safe instructions for giving us temporary access. You never need to share passwords.",
      badge: null,
      done: false,
    },
    {
      title: "Fixes applied, before and after report",
      body: "Once finished, the before and after scan comparison and a downloadable handover PDF appear on this page.",
      badge: null,
      done: false,
    },
  ];
  return (
    <Card>
      <h2 className="text-h3 font-semibold text-on-surface">
        What happens next
      </h2>
      <ol className="mt-3 space-y-3">
        {steps.map((st, i) => (
          <li key={st.title} className="flex gap-3">
            <span
              aria-hidden="true"
              className={
                st.done
                  ? "flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-caption font-semibold text-on-primary"
                  : "flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-outline text-caption font-semibold text-on-surface-muted"
              }
            >
              {st.done ? "\u2713" : i + 1}
            </span>
            <div>
              <p className="text-body-sm font-semibold text-on-surface">
                Step {i + 1} — {st.title}
                {st.badge && (
                  <span
                    className={
                      st.badge.done
                        ? "ml-2 rounded-full bg-surface-muted px-2 py-0.5 text-caption font-semibold text-on-surface-subtle"
                        : "ml-2 rounded-full bg-primary/10 px-2 py-0.5 text-caption font-semibold text-primary"
                    }
                  >
                    {st.badge.text}
                    {st.badge.done && st.badge.text === "Submitted"
                      ? " \u2713"
                      : ""}
                  </span>
                )}
              </p>
              <p className="text-body-sm text-on-surface-muted">{st.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function HandoverForm({
  workspaceId,
  order,
}: Readonly<{ workspaceId: string; order: OrderDetail }>) {
  const savedHost = order.job?.dnsHost?.trim() ?? "";
  const savedNotes = order.job?.customerNotes ?? "";
  const [dnsHost, setDnsHost] = useState(savedHost);
  const [notes, setNotes] = useState(savedNotes);
  const [editing, setEditing] = useState(savedHost === "");
  const [msg, setMsg] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const save = useUpdateJobDetails(workspaceId, order.id);
  const isCloudflare = dnsHost.trim().toLowerCase() === "cloudflare";

  if (!editing) {
    return (
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-h3 font-semibold text-on-surface">
              Your details are with our team
            </h2>
            <p className="mt-1 text-body-sm text-on-surface-muted">
              DNS host:{" "}
              <span className="font-semibold text-on-surface">{savedHost}</span>
            </p>
            {savedNotes && (
              <p className="mt-1 whitespace-pre-line text-body-sm text-on-surface-muted">
                Notes: {savedNotes}
              </p>
            )}
          </div>
          <Button
            variant="secondary"
            onClick={() => {
              setDnsHost(savedHost);
              setNotes(savedNotes);
              setMsg(null);
              setEditing(true);
            }}
          >
            Edit details
          </Button>
        </div>
        {msg && (
          <Alert variant={msg.kind} className="mt-3">
            {msg.text}
          </Alert>
        )}
      </Card>
    );
  }

  return (
    <Card>
      <h2 className="text-h3 font-semibold text-on-surface">
        Step 2: Help us prepare your fixes
      </h2>
      <p className="mt-1 text-body-sm text-on-surface-muted">
        This helps our engineer send you the right access instructions.
      </p>
      <form
        className="mt-4 space-y-3"
        onSubmit={(ev) => {
          ev.preventDefault();
          setMsg(null);
          save.mutate(
            { dnsHost: dnsHost.trim(), customerNotes: notes.trim() },
            {
              onSuccess: () => {
                setMsg({
                  kind: "success",
                  text: "Saved. Our team can see your update.",
                });
                if (dnsHost.trim() !== "") setEditing(false);
              },
              onError: (e) =>
                setMsg({ kind: "error", text: billingErrorMessage(e) }),
            },
          );
        }}
      >
        <div>
          <label
            htmlFor="dfy-dns-host"
            className="block text-caption font-semibold text-on-surface-subtle"
          >
            Where did you buy your domain?
          </label>
          <fieldset className="mt-1 flex flex-wrap gap-2">
            <legend className="sr-only">Common DNS providers</legend>
            {DNS_PROVIDERS.map((p) => (
              <Button
                key={p}
                type="button"
                size="sm"
                variant={dnsHost === p ? "primary" : "secondary"}
                aria-pressed={dnsHost === p}
                onClick={() => setDnsHost(p)}
              >
                {p}
              </Button>
            ))}
          </fieldset>
          <div className="mt-2 max-w-sm">
            <Input
              id="dfy-dns-host"
              value={dnsHost}
              maxLength={120}
              onChange={(e) => setDnsHost(e.target.value)}
              placeholder="Or type your provider"
            />
          </div>
          {isCloudflare && (
            <p className="mt-2 text-body-sm text-on-surface-muted">
              Tip: with Cloudflare you can wait for our team’s instructions,
              which will show you how to grant limited, temporary access.
            </p>
          )}
        </div>
        <div>
          <label
            htmlFor="dfy-notes"
            className="block text-caption font-semibold text-on-surface-subtle"
          >
            Notes for the team (optional)
          </label>
          <Textarea
            id="dfy-notes"
            value={notes}
            maxLength={2000}
            rows={3}
            onChange={(e) => setNotes(e.target.value)}
            aria-describedby="dfy-notes-help"
          />
          <p
            id="dfy-notes-help"
            className="mt-1 text-caption text-on-surface-muted"
          >
            Never enter passwords, API tokens or recovery codes here. We will
            tell you how to share access safely.
          </p>
        </div>
        {msg && <Alert variant={msg.kind}>{msg.text}</Alert>}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" variant="primary" loading={save.isPending}>
            Save details
          </Button>
          {savedHost !== "" && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setMsg(null);
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          )}
        </div>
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
  const delta =
    before?.score !== null &&
    before?.score !== undefined &&
    after?.score !== null &&
    after?.score !== undefined
      ? after.score - before.score
      : null;
  let deltaClass = "";
  if (delta !== null && delta > 0) deltaClass = "text-pass";
  else if (delta !== null && delta < 0) deltaClass = "text-fail";
  return (
    <Card>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-h3 font-semibold text-on-surface">
          Before and after
        </h2>
        {delta !== null && (
          <p className="text-body-sm font-semibold text-on-surface-subtle">
            Change:{" "}
            <span className={deltaClass}>
              {delta > 0 ? `+${delta}` : delta} points
            </span>
          </p>
        )}
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <ScanBox title="Before our work" scan={before} />
        <ScanBox title="After our work" scan={after} />
      </div>
    </Card>
  );
}

function FollowUpNote({
  followUp,
}: Readonly<{ followUp: NonNullable<OrderDetail["followUp"]> }>) {
  const date = (iso: string) => new Date(iso).toLocaleDateString();
  let text: string;
  if (followUp.status === "COMPLETE") {
    text = `Follow-up scan completed on ${date(followUp.completedAt ?? followUp.dueAt)}: score ${followUp.followUpScore ?? "unavailable"} (${followUp.afterScore ?? "unavailable"} when we finished).${followUp.regressed ? " The score is lower than when we finished." : ""}`;
  } else if (followUp.status === "SCHEDULED" || followUp.status === "RUNNING") {
    text = `We will run one follow-up scan around ${date(followUp.dueAt)} and email you the result.`;
  } else {
    text =
      "The follow-up scan could not be completed. Contact us if you would like it run.";
  }
  return <p className="mt-2 text-body-sm text-on-surface-muted">{text}</p>;
}

function FixesCard({
  order,
  workspaceId,
  isOwner,
}: Readonly<{
  order: OrderDetail;
  workspaceId: string;
  isOwner: boolean;
}>) {
  const approve = useApproveAgreedFixes(workspaceId, order.id);
  const jobOpen =
    order.job !== null &&
    order.job.status !== "DONE" &&
    order.job.status !== "CANCELED";

  return (
    <Card>
      <h2 className="text-h3 font-semibold text-on-surface">Agreed fixes</h2>
      {order.followUp && <FollowUpNote followUp={order.followUp} />}
      {order.platforms.length > 0 && (
        <p className="mt-2 text-body-sm text-on-surface-muted">
          Sending platforms in scope:{" "}
          {order.platforms
            .map((p) =>
              p === "OTHER" && order.otherPlatformName
                ? `Other (${order.otherPlatformName})`
                : platformLabel(p),
            )
            .join(", ")}
          {order.authorisedAt
            ? `. DNS changes authorised on ${new Date(order.authorisedAt).toLocaleDateString()}.`
            : "."}
        </p>
      )}
      {order.agreedFixes.length > 0 && (
        <>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-body-sm text-on-surface-subtle">
            {order.agreedFixes.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
          {order.agreedFixesApproval && (
            <p className="mt-3 text-body-sm font-medium text-pass">
              Approved on {formatDate(order.agreedFixesApproval.approvedAt)}.
            </p>
          )}
          {!order.agreedFixesApproval && jobOpen && (
            <div className="mt-4 space-y-2">
              {approve.isError && (
                <Alert variant="error">
                  {billingErrorMessage(approve.error)}
                </Alert>
              )}
              {isOwner ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => approve.mutate()}
                  disabled={approve.isPending || !workspaceId}
                >
                  {approve.isPending ? "Approving..." : "Approve agreed fixes"}
                </Button>
              ) : (
                <p className="text-body-sm text-on-surface-muted">
                  Awaiting workspace owner approval of these fixes.
                </p>
              )}
            </div>
          )}
        </>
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

const STATUS_TEXT: Record<string, string> = {
  FAIL: "Failing",
  WARNING: "Warning",
  NOT_ASSESSED: "Not assessed",
};

export function ReportCard({
  report,
  pdfPath,
  domain,
}: Readonly<{ report: CompletionReport; pdfPath: string; domain: string }>) {
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-h3 font-semibold text-on-surface">
            Completion report
          </h2>
          <p className="mt-1 text-caption text-on-surface-muted">
            Generated {formatDate(report.generatedAt)}
          </p>
        </div>
        <DownloadButton
          path={pdfPath}
          fallbackFileName={`handover-${domain}.pdf`}
          label="Download handover PDF"
        />
      </div>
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
      {report.platformEvidence && report.platformEvidence.length > 0 && (
        <section className="mt-4" aria-label="Sending platforms">
          <h3 className="text-body font-semibold text-on-surface">
            Sending platforms
          </h3>
          <ul className="mt-1 space-y-1 text-body-sm text-on-surface-subtle">
            {report.platformEvidence.map((p) => (
              <li key={p.platform}>
                <span className="font-medium">
                  {platformLabel(p.platform)}:{" "}
                </span>
                {p.note ?? "No evidence recorded by our team."}
              </li>
            ))}
          </ul>
        </section>
      )}
      {report.dnsEvidence && (
        <section className="mt-4" aria-label="DNS changes">
          <h3 className="text-body font-semibold text-on-surface">
            DNS changes seen between the two scans
          </h3>
          <p className="mt-1 text-caption text-on-surface-muted">
            {report.dnsEvidence.note}
          </p>
          {report.dnsEvidence.changes.length === 0 ? (
            <p className="mt-1 text-body-sm text-on-surface-subtle">
              No DNS record differences were observed between the scans.
            </p>
          ) : (
            <ul className="mt-2 space-y-2 text-body-sm">
              {report.dnsEvidence.changes.map((c) => (
                <li key={`${c.type}-${c.name}`}>
                  <span className="font-medium text-on-surface">
                    {c.change} · {c.type} ·{" "}
                    <span className="break-all font-mono">{c.name}</span>
                  </span>
                  {c.before.length > 0 && (
                    <p className="break-all font-mono text-caption text-on-surface-muted">
                      Before: {c.before.join(" | ")}
                    </p>
                  )}
                  {c.after.length > 0 && (
                    <p className="break-all font-mono text-caption text-on-surface-muted">
                      After: {c.after.join(" | ")}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
          {report.dnsEvidence.truncated && (
            <p className="mt-1 text-caption text-on-surface-muted">
              The list was shortened.
            </p>
          )}
        </section>
      )}
      {report.appliedChanges && report.appliedChanges.length > 0 && (
        <section className="mt-4" aria-label="DNS edits we made">
          <h3 className="text-body font-semibold text-on-surface">
            DNS edits we made
          </h3>
          <ul className="mt-2 space-y-3 text-body-sm">
            {report.appliedChanges.map((a) => (
              <li key={`${a.at}-${a.action}`}>
                <span className="font-medium text-on-surface">
                  {a.action}
                  {a.service ? ` (${a.service})` : ""} ·{" "}
                  {new Date(a.at).toLocaleDateString("en-GB")}
                </span>
                {a.records.map((r) => (
                  <div key={`${r.type}-${r.name}`} className="mt-1">
                    <p className="break-all font-mono text-caption">
                      {r.op} {r.type} {r.name}
                    </p>
                    {r.before && (
                      <p className="break-all font-mono text-caption text-on-surface-muted">
                        Before: {r.before}
                      </p>
                    )}
                    {r.after && (
                      <p className="break-all font-mono text-caption text-on-surface-muted">
                        After: {r.after}
                      </p>
                    )}
                  </div>
                ))}
              </li>
            ))}
          </ul>
        </section>
      )}
      {report.outstanding && (
        <section className="mt-4" aria-label="Still outstanding">
          <h3 className="text-body font-semibold text-on-surface">
            Still outstanding
          </h3>
          {report.outstanding.items.length === 0 ? (
            <p className="mt-1 text-body-sm text-on-surface-subtle">
              The after-scan recorded no warnings, failures or unassessed
              checks.
            </p>
          ) : (
            <ul className="mt-1 list-disc space-y-1 pl-5 text-body-sm text-on-surface-subtle">
              {report.outstanding.items.map((i) => (
                <li key={i.checkType}>
                  <span className="font-medium">
                    {STATUS_TEXT[i.status] ?? i.status}
                  </span>{" "}
                  ·{" "}
                  {CHECK_METADATA_BY_TYPE[i.checkType]?.label ??
                    humanizeEnum(i.checkType)}
                  {i.summary ? `: ${i.summary}` : ""}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1 text-caption text-on-surface-muted">
            Not assessed means a check could not be run. It is not a pass. Some
            steps may also need confirming inside your sending platform.
          </p>
        </section>
      )}
    </Card>
  );
}

function PaymentsCard({ order }: Readonly<{ order: OrderDetail }>) {
  if (order.payments.length === 0) return null;
  const contactEmail = getQuoteContactEmail();
  const showRefundNote =
    order.status === "PAID" || order.status === "IN_PROGRESS";
  const refundSubject = encodeURIComponent(
    `Done for You refund request (${order.domainName ?? order.id})`,
  );
  return (
    <Card padding="none">
      <h2 className="p-4 pb-0 text-h3 font-semibold text-on-surface">
        Payments
      </h2>
      <ul className="mt-2 divide-y divide-outline-subtle">
        {order.payments.map((p) => {
          let paymentLabel = "Payment";
          if (p.kind === "REFUND") paymentLabel = "Refund";
          else if (p.status === "FAILED") paymentLabel = "Failed payment";
          return (
            <li
              key={p.id}
              className="flex flex-wrap items-center justify-between gap-3 p-4 text-body-sm"
            >
              <span>
                {formatDate(p.createdAt)} · {paymentLabel}
              </span>
              <span className="flex items-center gap-3">
                <span className="font-semibold">
                  {p.kind === "REFUND" ? "−" : ""}
                  {formatMoney(p.amountMinor, p.currency)}
                </span>
                {isSafeCheckoutUrl(p.receiptUrl) && (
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
          );
        })}
      </ul>
      {showRefundNote && (
        <p className="border-t border-outline-subtle px-4 py-3 text-caption text-on-surface-muted">
          One-time payment — there is no recurring subscription to cancel. Need
          to cancel or request a refund before work begins?{" "}
          {contactEmail ? (
            <a
              href={`mailto:${contactEmail}?subject=${refundSubject}`}
              className="font-medium text-primary underline-offset-2 hover:underline"
            >
              Email {contactEmail}
            </a>
          ) : (
            "Contact our support team"
          )}{" "}
          with your order details.
        </p>
      )}
    </Card>
  );
}
