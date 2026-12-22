"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert } from "@/components/ui/alert";
import { Button, getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { SkeletonRows } from "@/components/ui/skeleton";
import { useWorkspaces } from "@/features/workspaces/use-active-workspace";
import { isSafeCheckoutUrl } from "../safe-url";
import { ProtectActivationPanel } from "./protect-activation-panel";
import { ProtectIntentBanner } from "./protect-intent-banner";
import { canStartProtectCheckout } from "../protect-selection";
import { usePricing } from "../api/pricing.api";
import { QUANTITY_REDUCTION_COPY } from "../billing-copy";
import { formatMoney, monthlyEstimateMinor } from "../money";
import { SubscriptionManagement } from "./subscription-management";
import type { WorkspaceEntitlements } from "../api/billing.api";
import { billingErrorMessage } from "../billing-errors";
import {
  SUBSCRIPTION_STATUS_LABEL,
  billingPermission,
  formatDate,
  paymentStatusLabel,
} from "../billing-state";
import {
  useBillingSummary,
  useChangeQuantity,
  useConfirmProtectCheckout,
  useEntitlements,
  usePortalSession,
} from "../use-billing";


export { isSafeCheckoutUrl };

export function WorkspaceBilling({
  workspaceId: workspaceIdProp,
}: Readonly<{ workspaceId?: string }> = {}) {
  const params = useParams<{ workspaceId?: string }>();
  const workspaceId = (workspaceIdProp ?? params?.workspaceId) as string;
  const workspaces = useWorkspaces();
  const workspace = workspaces.data?.workspaces.find(
    (w) => w.id === workspaceId,
  );
  const permission = billingPermission(workspace?.role ?? null);
  const canSeeSummary = permission !== "NONE";

  const checkoutReturn = useCheckoutReturn();
  const sessionId = useCheckoutSessionId();
  // Sync-on-return: confirm once with the backend (which reads Stripe). The polling below stays as
  // the fallback when session_id is absent, the call fails or payment is still pending.
  const confirmCheckout = useConfirmProtectCheckout(workspaceId);
  const confirmedSession = useRef<string | null>(null);
  useEffect(() => {
    if (checkoutReturn !== "success" || !sessionId || !workspaceId) return;
    if (confirmedSession.current === sessionId) return;
    confirmedSession.current = sessionId;
    // Only the OWNER can confirm a checkout; other roles rely on the backend webhook + polling.
    if (workspace?.role !== "OWNER") return;
    confirmCheckout.mutate(sessionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per session id
  }, [checkoutReturn, sessionId, workspaceId, workspace?.role]);
  const [pollExpired, setPollExpired] = useState(false);
  useEffect(() => {
    if (checkoutReturn !== "success") return;
    const t = setTimeout(() => setPollExpired(true), 90_000);
    return () => clearTimeout(t);
  }, [checkoutReturn]);
  // After returning from checkout, keep re-reading the backend until it confirms Protect.
  const entitlementsQuery = useEntitlements(workspaceId, {
    pollMs: checkoutReturn === "success" && !pollExpired ? 3000 : false,
  });
  const summaryQuery = useBillingSummary(workspaceId, canSeeSummary);
  const { pricing } = usePricing();

  if (workspaces.isLoading || entitlementsQuery.isLoading) {
    return (
      <div className="space-y-4">
        <PageHeader title="Billing & plans" />
        <Card>
          <SkeletonRows rows={4} label="Loading billing" />
        </Card>
      </div>
    );
  }
  if (!workspace || entitlementsQuery.isError || !entitlementsQuery.data) {
    return (
      <div className="space-y-4">
        <PageHeader title="Billing & plans" />
        <Alert variant="error" title="Billing unavailable">
          {entitlementsQuery.isError
            ? billingErrorMessage(entitlementsQuery.error)
            : "This workspace could not be found."}
        </Alert>
      </div>
    );
  }

  const e = entitlementsQuery.data;
  const summary = summaryQuery.data;
  return (
    <div className="space-y-6">
      <PageHeader
        title="Billing & plans"
        description={`Protect subscription for ${workspace.name}.`}
      />
      <StatusCard
        e={e}
        unitMinor={pricing.protect.unitAmountMinor}
        workspaceName={workspace.name}
        protectedDomains={summary?.usage.protectedDomains ?? null}
        savedDomains={summary?.usage.savedDomains ?? null}
      />
      {checkoutReturn === "success" && e.tier === "PROTECT" && (
        <RefreshAfterConfirmation />
      )}
      {confirmCheckout.isError && permission === "MANAGE" && (
        <Alert variant="error" title="Could not confirm checkout">
          {billingErrorMessage(confirmCheckout.error)} We keep checking with the
          payment provider automatically.
        </Alert>
      )}
      <ProtectIntentBanner
        workspaceId={workspaceId}
        enabled={canSeeSummary}
        isOwner={workspace.role === "OWNER"}
      />
      <CheckoutReturnNotice
        state={checkoutReturn}
        e={e}
        pollExpired={pollExpired}
        unitMinor={pricing.protect.unitAmountMinor}
      />
      <SubscriptionNotices
        e={e}
        paymentAction={
          permission === "MANAGE" ? (
            <UpdatePaymentButton workspaceId={workspaceId} />
          ) : undefined
        }
      />
      {permission !== "NONE" && (
        <ProtectActivationPanel workspaceId={workspaceId} entitlements={e} />
      )}
      {permission === "NONE" && (
        <Alert variant="info" title="Billing is managed by the workspace owner">
          You can see which plan this workspace is on. Payment methods, checkout
          and cancellation are available to the owner only.
        </Alert>
      )}
      {permission === "VIEW" && (
        <Alert variant="info" title="View only">
          Admins can see billing but only the workspace owner can start, change
          or cancel the subscription.
        </Alert>
      )}
      {summaryQuery.isError && canSeeSummary && (
        <Alert variant="error">{billingErrorMessage(summaryQuery.error)}</Alert>
      )}
      {permission === "MANAGE" && summary && (
        <>
          <OwnerActions
            key={workspaceId}
            unitMinor={pricing.protect.unitAmountMinor}
            workspaceId={workspaceId}
            e={e}
            paymentsAvailable={summary.paymentsAvailable}
            protectedDomains={summary.usage.protectedDomains}
            eligibleDomains={summary.usage.eligibleDomains}
          />
          <SubscriptionManagement
            workspaceId={workspaceId}
            e={e}
            paymentsAvailable={summary.paymentsAvailable}
          />
        </>
      )}
    </div>
  );
}

/**
 * Mounted only after the BACKEND confirms Protect following a checkout return: refreshes the
 * sidebar, overview, monitoring and payment data that depend on the new entitlement, once.
 */
function RefreshAfterConfirmation() {
  const qc = useQueryClient();
  useEffect(() => {
    for (const key of [
      ["billing"],
      ["monitoring"],
      ["protection-monitoring"],
      ["protected-domains-list"],
    ])
      void qc.invalidateQueries({ queryKey: key });
  }, [qc]);
  return null;
}

/** Reads ?session_id=cs_… (Stripe Checkout Session id appended to the success URL). */
function useCheckoutSessionId(): string | null {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("session_id");
    setId(v && /^cs_[A-Za-z0-9_]+$/.test(v) ? v : null);
  }, []);
  return id;
}

/** Reads ?checkout=success|canceled once (set by the payment provider return URL). */
function useCheckoutReturn(): "success" | "canceled" | null {
  const [state, setState] = useState<"success" | "canceled" | null>(null);
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("checkout");
    setState(v === "success" || v === "canceled" ? v : null);
  }, []);
  return state;
}

/** The redirect proves nothing: the message follows what the backend confirms. */
export function CheckoutReturnNotice({
  state,
  e,
  pollExpired,
  unitMinor,
}: Readonly<{
  state: "success" | "canceled" | null;
  e: WorkspaceEntitlements;
  pollExpired: boolean;
  unitMinor?: number;
}>) {
  if (state === "canceled") {
    const hasSubscription = e.subscription !== null;
    return (
      <Alert variant="info" title="Checkout canceled">
        {hasSubscription
          ? "Nothing was charged and your existing subscription is unchanged. You can retry the change whenever you are ready."
          : "Nothing was charged. You can start Protect again whenever you are ready."}
      </Alert>
    );
  }
  if (state !== "success") return null;
  const sub = e.subscription;
  if (e.tier === "PROTECT") {
    return (
      <div className="space-y-3">
        <Alert variant="success" title="Protect is active">
          Your payment was confirmed. Review your protected domains and set up
          monitoring on the{" "}
          <Link
            href="/dashboard/protected-domains"
            className="font-semibold underline"
          >
            Protected domains
          </Link>{" "}
          page.
        </Alert>
        <ProtectConfirmedCard e={e} unitMinor={unitMinor} />
      </div>
    );
  }
  if (
    sub &&
    (sub.status === "INCOMPLETE_EXPIRED" ||
      sub.status === "PAST_DUE" ||
      sub.status === "UNPAID")
  ) {
    return (
      <Alert variant="error" title="Your payment did not go through">
        Protect has not been switched on and nothing is monitored yet. Check
        your card details, then start Protect again from{" "}
        <Link
          href="/dashboard/protected-domains"
          className="font-semibold underline"
        >
          Protected domains
        </Link>
        . Your free scans and reports are unaffected.
      </Alert>
    );
  }
  return (
    <Alert variant="info" title="Payment pending">
      {pollExpired ? (
        <>
          We have not received confirmation from the payment provider yet.
          Protect turns on automatically once payment is confirmed; refresh this
          page later. Nothing is monitored until then. If you were not charged,
          you can{" "}
          <Link
            href="/dashboard/protected-domains"
            className="font-semibold underline"
          >
            try again
          </Link>
          .
        </>
      ) : (
        "Waiting for the payment provider to confirm your payment. Protect turns on as soon as it does."
      )}
    </Alert>
  );
}

/** Shown only after the backend reports tier PROTECT; every figure comes from entitlements. */
export function ProtectConfirmedCard({
  e,
  unitMinor,
}: Readonly<{ e: WorkspaceEntitlements; unitMinor?: number }>) {
  const qty = e.subscription?.quantity ?? e.protectedDomainQuantity;
  const features: Array<[boolean, string]> = [
    [e.scheduledMonitoring, "Scheduled monitoring of your protected domains"],
    [e.continuousDmarc, "Automatic fake-email monitoring (DMARC reports)"],
    [e.scheduledMonitoring, "Real email testing (live header & authentication checks)"],
    [e.lookalikeMonitoring, "Look-alike website alerts"],
    [e.automatedAlerts, "Security alerts and score history"],
  ];
  const renewal = formatDate(e.subscription?.currentPeriodEnd);
  return (
    <Card aria-labelledby="protect-confirmed-title">
      <h2
        id="protect-confirmed-title"
        className="text-h3 font-semibold text-on-surface"
      >
        What you now have
      </h2>
      <dl className="mt-3 grid gap-3 sm:grid-cols-3">
        <div>
          <dt className="text-caption text-on-surface-muted">Subscription</dt>
          <dd className="text-body font-semibold text-on-surface">
            {e.subscription
              ? SUBSCRIPTION_STATUS_LABEL[e.subscription.status]
              : "Active"}
          </dd>
        </div>
        <div>
          <dt className="text-caption text-on-surface-muted">
            Protected-domain quantity
          </dt>
          <dd className="text-body font-semibold text-on-surface">{qty}</dd>
        </div>
        {unitMinor !== undefined && (
          <div>
            <dt className="text-caption text-on-surface-muted">
              Monthly price
            </dt>
            <dd className="text-body font-semibold text-on-surface">
              {formatMoney(monthlyEstimateMinor(unitMinor, qty))} ({qty} ×{" "}
              {formatMoney(unitMinor)})
            </dd>
          </div>
        )}
      </dl>
      {renewal && (
        <p className="mt-2 text-body-sm text-on-surface-muted">
          Next billing date: {renewal}
        </p>
      )}
      <ul className="mt-3 list-disc space-y-1 pl-5 text-body-sm text-on-surface">
        {features
          .filter(([on]) => on)
          .map(([, label]) => (
            <li key={label}>{label}</li>
          ))}
      </ul>
      <p className="mt-3 text-body-sm text-on-surface-muted">
        Monitoring runs only for domains you switch on, so choose and activate
        them next.
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Link
          href="/dashboard/protected-domains"
          className={getButtonClassName("primary", "md")}
        >
          Choose protected domains
        </Link>
        <Link
          href="/dashboard/notifications"
          className={getButtonClassName("secondary", "md")}
        >
          View security alerts
        </Link>
      </div>
    </Card>
  );
}

function StatusCard({
  unitMinor,
  e,
  workspaceName,
  protectedDomains,
  savedDomains,
}: Readonly<{
  unitMinor: number;
  e: WorkspaceEntitlements;
  workspaceName: string;
  protectedDomains: number | null;
  savedDomains: number | null;
}>) {
  const sub = e.subscription;
  const isEnded =
    sub?.status === "CANCELED" || sub?.status === "INCOMPLETE_EXPIRED";
  const renewal = formatDate(sub?.currentPeriodEnd);
  const rows: Array<[string, string]> = [
    ["Billing workspace", workspaceName],
    [
      "Plan",
      e.tier === "PROTECT"
        ? "Protect (monthly, per protected domain)"
        : "Free Check",
    ],
    [
      "Subscription status",
      sub ? SUBSCRIPTION_STATUS_LABEL[sub.status] : "No subscription",
    ],
    ["Payment status", paymentStatusLabel(sub)],
    ["Protected-domain quantity", sub && !isEnded ? String(sub.quantity) : "0"],
    [
      "Monthly amount",
      sub && !isEnded
        ? `${formatMoney(monthlyEstimateMinor(unitMinor, sub.quantity))} (${sub.quantity} × ${formatMoney(unitMinor)})`
        : formatMoney(0),
    ],
    [
      "Protected domains in use",
      protectedDomains === null
        ? "Visible to owners and admins"
        : String(protectedDomains),
    ],
    [
      "Saved domains",
      savedDomains === null
        ? `Limit ${e.maxSavedDomains}`
        : `${savedDomains} of ${e.maxSavedDomains}`,
    ],
  ];
  if (renewal && !isEnded)
    rows.push([
      sub?.cancelAtPeriodEnd ? "Access ends" : "Next billing date",
      renewal,
    ]);
  return (
    <Card>
      <dl className="grid gap-3 sm:grid-cols-2">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt className="text-caption text-on-surface-muted">{k}</dt>
            <dd className="text-body font-semibold text-on-surface">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-body-sm text-on-surface-muted">
        Free features, scan history and reports are always available, whatever
        the subscription state.
      </p>
    </Card>
  );
}

/** One-click route to the payment provider's page for updating the card, shown inside payment warnings. */
export function UpdatePaymentButton({
  workspaceId,
}: Readonly<{ workspaceId: string }>) {
  const portal = usePortalSession(workspaceId);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        size="sm"
        variant="secondary"
        disabled={portal.isPending}
        onClick={() =>
          portal.mutate(undefined, {
            onSuccess: ({ url }) => {
              if (isSafeCheckoutUrl(url)) window.location.assign(url);
              else
                setError("The payment provider returned an invalid address.");
            },
            onError: (err) => setError(billingErrorMessage(err)),
          })
        }
      >
        {portal.isPending ? "Opening…" : "Update payment method"}
      </Button>
      {error && (
        <span role="alert" className="text-caption text-error">
          {error}
        </span>
      )}
    </div>
  );
}

export function SubscriptionNotices({
  e,
  paymentAction,
}: Readonly<{ e: WorkspaceEntitlements; paymentAction?: ReactNode }>) {
  const sub = e.subscription;
  if (!sub) return null;
  const end = formatDate(sub.accessEndsAt);
  return (
    <div className="space-y-3">
      {sub.status === "INCOMPLETE" && (
        <Alert variant="info" title="Payment pending">
          The subscription is not active until the payment provider confirms
          payment. This page reflects the confirmed state only.
        </Alert>
      )}
      {sub.inGracePeriod && (
        <Alert
          variant="warning"
          title="Payment past due"
          action={paymentAction}
        >
          Protect features stay on during the grace period
          {end ? ` that ends on ${end}` : ""}. Update the payment to avoid
          losing them.
        </Alert>
      )}
      {!sub.inGracePeriod &&
        (sub.status === "PAST_DUE" ||
          sub.status === "UNPAID" ||
          sub.reason === "PERIOD_LAPSED") && (
          <Alert
            variant="error"
            title="Protect is paused because of a payment problem"
            action={paymentAction}
          >
            Monitoring, automatic fake-email monitoring and alerts are not running.
            Your reports and history are unaffected.
          </Alert>
        )}
      {sub.cancelAtPeriodEnd && sub.status !== "CANCELED" && (
        <Alert variant="warning" title="Cancellation scheduled">
          Protect stays active until{" "}
          {formatDate(sub.currentPeriodEnd) ?? "the end of the paid period"},
          then ends.
        </Alert>
      )}
      {sub.status === "CANCELED" && (
        <Alert variant="info" title="Subscription canceled">
          Protect is no longer active. You keep Free features and all past
          reports.
        </Alert>
      )}
    </div>
  );
}

function OwnerActions({
  unitMinor,
  workspaceId,
  e,
  paymentsAvailable,
  protectedDomains,
  eligibleDomains,
}: Readonly<{
  unitMinor: number;
  workspaceId: string;
  e: WorkspaceEntitlements;
  paymentsAvailable: boolean;
  protectedDomains: number;
  eligibleDomains: number;
}>) {
  const sub = e.subscription;
  const isProtect = e.tier === "PROTECT" && sub !== null;
  const [quantityInput, setQuantityInput] = useState(
    String(sub?.quantity ?? Math.max(1, protectedDomains)),
  );
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<{
    kind: "success" | "info" | "error";
    text: string;
  } | null>(null);
  const changeQuantity = useChangeQuantity(workspaceId);

  const { pricing } = usePricing();
  const maxQuantity = pricing.protect.maxDomains;
  const maxKnown = Number.isFinite(maxQuantity);
  const quantity = Number(quantityInput);
  // When the limit has not loaded, only the lower bound is checked locally; the backend rejects
  // anything above its own limit and that error is shown.
  const validQuantity =
    Number.isInteger(quantity) &&
    quantity >= 1 &&
    (!maxKnown || quantity <= maxQuantity);
  const busy = changeQuantity.isPending;
  const quantityError = !validQuantity
    ? maxKnown
      ? `Enter a whole number from 1 to ${maxQuantity}.`
      : "Enter a whole number of 1 or more."
    : isProtect && quantity < protectedDomains
      ? `${protectedDomains} domains are protected. Remove protection from some first.`
      : null;

  const fail = (err: unknown) => {
    setResult({ kind: "error", text: billingErrorMessage(err) });
    setConfirming(false);
  };

  const confirm = () => {
    if (busy || !confirming) return;
    changeQuantity.mutate(quantity, {
      onSuccess: (res) => {
        const change = res.quantityChange;
        if (change?.status === "REQUIRES_PAYMENT") {
          // Nothing is granted until Stripe confirms payment; send the owner to the hosted confirmation page.
          const safeUrl = isSafeCheckoutUrl(change.paymentUrl);
          setResult({
            kind: safeUrl ? "info" : "error",
            text: safeUrl
              ? `Confirm and pay on Stripe to increase to ${change.requestedQuantity} protected domains. Redirecting you to Stripe…`
              : `Payment is required to increase to ${change.requestedQuantity} protected domains, but no Stripe confirmation page is available. Please try again or open Manage billing.`,
          });
          setConfirming(false);
          if (safeUrl) {
            window.location.assign(change.paymentUrl as string);
          }
          return;
        }
        setResult({
          kind: "success",
          text: `Protected-domain quantity is now ${quantity}.`,
        });
        setConfirming(false);
      },
      onError: fail,
    });
  };

  return (
    <Card>
      <h2 className="text-h3 font-semibold text-on-surface">Manage Protect</h2>
      {!paymentsAvailable && (
        <Alert
          variant="info"
          title="Payments are not available yet"
          className="mt-3"
        >
          Subscriptions cannot be started or changed until payments are enabled.
          Nothing has been charged.
        </Alert>
      )}
      {canStartProtectCheckout(sub) && (
        <div className="mt-3 space-y-3">
          <p className="text-body-sm text-on-surface-subtle">
            Protect is {formatMoney(unitMinor)} per protected domain per month.
            Choose the domains you want to protect, review the price, then pay
            securely on Stripe.
          </p>
          <Link
            href="/dashboard/protected-domains"
            className={getButtonClassName("primary", "md")}
          >
            Choose domains to protect
          </Link>
        </div>
      )}
      {result && (
        <Alert variant={result.kind} className="mt-3">
          {result.text}
        </Alert>
      )}

      <div className="mt-4 flex flex-wrap items-end gap-3">
        {isProtect ? (
          <div>
            <label
              htmlFor="protect-quantity"
              className="block text-caption font-semibold text-on-surface-subtle"
            >
              Protected domains
            </label>
            <Input
              id="protect-quantity"
              type="number"
              inputMode="numeric"
              min={1}
              max={maxKnown ? maxQuantity : undefined}
              value={quantityInput}
              onChange={(ev) => setQuantityInput(ev.target.value)}
              aria-invalid={quantityError ? true : undefined}
              aria-describedby="protect-quantity-help"
              className="w-28"
            />
          </div>
        ) : null}
        {isProtect && (
          <Button
            variant="secondary"
            onClick={() => setConfirming(true)}
            disabled={
              busy ||
              !paymentsAvailable ||
              Boolean(quantityError) ||
              quantity === sub.quantity
            }
            loading={changeQuantity.isPending}
          >
            Update quantity
          </Button>
        )}
      </div>
      {isProtect && (
        <p
          id="protect-quantity-help"
          className={
            quantityError
              ? "mt-2 text-caption text-error"
              : "mt-2 text-caption text-on-surface-muted"
          }
        >
          {quantityError ??
            `You pay for protected domains, not saved domains. ${eligibleDomains} verified domain${eligibleDomains === 1 ? " is" : "s are"} eligible.`}
        </p>
      )}

      {confirming && (
        <ConfirmDialog
          open
          title="Change protected-domain quantity?"
          description={`The subscription quantity changes from ${sub?.quantity ?? 0} to ${quantity}, so the monthly amount changes from ${formatMoney(monthlyEstimateMinor(unitMinor, sub?.quantity ?? 0))} to ${formatMoney(monthlyEstimateMinor(unitMinor, quantity))}. ${quantity > (sub?.quantity ?? 0) ? "You will be taken to Stripe to review and confirm the new quantity and pay the prorated amount for the rest of this billing period. The extra domains become available once Stripe confirms." : QUANTITY_REDUCTION_COPY}`}
          confirmLabel="Confirm change"
          variant="primary"
          isPending={busy}
          onConfirm={confirm}
          onCancel={() => !busy && setConfirming(false)}
        />
      )}
    </Card>
  );
}
