"use client";

import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button, getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { usePricing } from "../api/pricing.api";
import { billingErrorMessage } from "../billing-errors";
import { billingPermission } from "../billing-state";
import { isSafeCheckoutUrl } from "../safe-url";
import { formatMoney } from "../money";
import {
  canStartProtectCheckout,
  saveProtectSelection,
  summariseProtectSelection,
} from "../protect-selection";
import { useBillingSummary, useEntitlements, useStartCheckout } from "../use-billing";
import type { PanelDomain } from "./workspace-protection-panel";

/**
 * Domain-first Protect purchase. The owner chooses the domains, reviews the monthly price, then
 * continues to the existing Stripe Checkout. The backend checkout takes a quantity only, so the
 * quantity is the number of chosen domains and the choice is remembered in this tab to activate
 * them once the backend confirms the subscription (see ProtectActivationPanel).
 */
export function ProtectSetup({
  domains,
  savedTotal,
}: Readonly<{ domains: PanelDomain[]; savedTotal: number }>) {
  const { activeWorkspace, role } = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id ?? "";
  const isOwner = billingPermission(role) === "MANAGE";
  const { pricing, isError: pricingError, refetch: refetchPricing } = usePricing();
  const entitlements = useEntitlements(workspaceId).data;
  const summaryQuery = useBillingSummary(workspaceId, isOwner);
  const checkout = useStartCheckout(workspaceId);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preselected, setPreselected] = useState<string | null>(null);
  const appliedPreselect = useRef(false);

  // A report links here with ?domainId=. Preselect that domain once, only if it is one of this
  // workspace's verified domains. It is a convenience: the owner still reviews and confirms, and the
  // backend re-checks verification and entitlement at checkout.
  useEffect(() => {
    if (!isOwner || appliedPreselect.current || domains.length === 0) return;
    const wanted = new URLSearchParams(window.location.search).get("domainId");
    appliedPreselect.current = true;
    const match = wanted ? domains.find((d) => d.id === wanted && d.isVerified) : undefined;
    if (match) {
      setSelected(new Set([match.id]));
      setPreselected(match.name);
    }
  }, [domains, isOwner]);

  const unit = pricing.protect.unitAmountMinor;
  const max = pricing.protect.maxDomains;
  const verified = domains.filter((d) => d.isVerified);
  const unverified = domains.filter((d) => !d.isVerified);
  const summary = summariseProtectSelection(selected.size, unit, max);
  const paymentsAvailable = summaryQuery.data?.paymentsAvailable ?? true;
  const sub = entitlements?.subscription ?? null;

  if (!isOwner) {
    return (
      <Alert variant="info" title="Only the workspace owner can start Protect">
        Protect is billed to the workspace owner. Ask them to choose the domains
        to protect. Manual scans, reports and the Fix Wizard stay free for
        everyone.
      </Alert>
    );
  }
  if (!canStartProtectCheckout(sub)) {
    return (
      <Alert
        variant="info"
        title="You already have a Protect subscription"
        action={
          <Link href="/dashboard/billing" className={getButtonClassName("secondary", "sm")}>
            Open billing
          </Link>
        }
      >
        Manage its payment status, quantity and cancellation on the Billing
        page.
      </Alert>
    );
  }

  const toggle = (id: string) => {
    setError(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < max) next.add(id);
      return next;
    });
  };

  const proceed = () => {
    if (!summary.valid || checkout.isPending) return;
    saveProtectSelection(workspaceId, [...selected]);
    checkout.mutate(
      { quantity: selected.size, domainIds: [...selected] },
      {
      onSuccess: ({ checkoutUrl }) => {
        if (isSafeCheckoutUrl(checkoutUrl)) {
          window.location.assign(checkoutUrl);
        } else {
          setConfirming(false);
          setError("The payment provider returned an invalid checkout address.");
        }
      },
      onError: (err) => {
        setConfirming(false);
        setError(billingErrorMessage(err));
      },
      },
    );
  };

  const chosenNames = domains.filter((d) => selected.has(d.id)).map((d) => d.name);

  return (
    <Card aria-labelledby="protect-setup-title">
      <h2
        id="protect-setup-title"
        className="flex items-center gap-2 text-h3 font-semibold text-on-surface"
      >
        <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
        Choose the domains to protect
      </h2>
      <p className="mt-1 text-body-sm text-on-surface-muted">
        Protect adds scheduled monitoring, automatic fake-email monitoring,
        look-alike website alerts and security alerts. It is{" "}
        {formatMoney(unit)} per protected domain per month, up to {max} per
        workspace. Only verified domains can be protected. Scanning, reports and
        the Fix Wizard stay free for every saved domain.
      </p>

      {preselected && (
        <Alert variant="info" className="mt-4">
          {preselected} is selected from your report. Review the selection below, change it if you like,
          then continue to payment.
        </Alert>
      )}
      {!paymentsAvailable && (
        <Alert variant="info" title="Payments are not available yet" className="mt-4">
          Subscriptions cannot be started until payments are enabled. Nothing
          has been charged.
        </Alert>
      )}
      {pricingError && (
        <Alert
          variant="error"
          title="Pricing unavailable"
          className="mt-4"
          action={
            <Button size="sm" variant="secondary" onClick={() => refetchPricing?.()}>
              Retry
            </Button>
          }
        >
          We could not load the Protect price and domain limit, so domains
          cannot be selected right now. Nothing has been charged.
        </Alert>
      )}
      {error && (
        <Alert variant="error" className="mt-4">
          {error}
        </Alert>
      )}

      {verified.length === 0 ? (
        <Alert variant="info" title="No verified domains yet" className="mt-4">
          <p>
            {domains.length === 0
              ? "Add a domain and verify ownership first, then come back to protect it."
              : "Verify ownership of a domain first, then come back to protect it."}
          </p>
          <div className="mt-3">
            <Link href="/dashboard/domains" className={getButtonClassName("secondary", "sm")}>
              Go to domains
            </Link>
          </div>
        </Alert>
      ) : (
        <fieldset className="mt-4">
          <legend className="sr-only">Domains to protect</legend>
          <ul className="divide-y divide-outline-subtle rounded-lg border border-outline-subtle">
            {verified.map((d) => {
              const checked = selected.has(d.id);
              const atLimit = !checked && selected.size >= max;
              return (
                <li key={d.id}>
                  <label className="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2.5 hover:bg-surface-subtle has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60">
                    <input
                      type="checkbox"
                      className="h-4 w-4"
                      checked={checked}
                      disabled={atLimit || checkout.isPending || pricingError}
                      onChange={() => toggle(d.id)}
                    />
                    <span className="min-w-0 flex-1 break-all font-mono text-body-sm font-semibold text-on-surface">
                      {d.name}
                    </span>
                    <span className="text-caption text-on-surface-muted">
                      {formatMoney(unit)}/month
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          {unverified.length > 0 && (
            <p className="mt-2 text-caption text-on-surface-muted">
              {unverified.length} saved domain{unverified.length === 1 ? " is" : "s are"} not
              verified yet and cannot be protected:{" "}
              <Link href="/dashboard/domains" className="text-primary underline-offset-2 hover:underline">
                verify ownership
              </Link>
              .
            </p>
          )}
        </fieldset>
      )}

      {verified.length > 0 && (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-surface-subtle p-4">
          <div aria-live="polite">
            <p className="text-body font-semibold text-on-surface">
              {summary.count} domain{summary.count === 1 ? "" : "s"} selected ·{" "}
              {formatMoney(summary.monthlyMinor)} per month
            </p>
            <p className="text-caption text-on-surface-muted">
              {summary.count} × {formatMoney(unit)}, GBP, before any applicable tax. Maximum {max}{" "}
              per workspace. Saved domains: {savedTotal}.
            </p>
            {selected.size > 0 && summary.problem && (
              <p className="mt-1 text-caption text-error">{summary.problem}</p>
            )}
          </div>
          <Button
            onClick={() => setConfirming(true)}
            disabled={!summary.valid || !paymentsAvailable || checkout.isPending || pricingError}
          >
            Review and continue
          </Button>
        </div>
      )}

      {confirming && (
        <ConfirmDialog
          open
          title="Confirm Protect subscription"
          description={`${summary.count} domain${summary.count === 1 ? "" : "s"} (${chosenNames.join(", ")}) · ${formatMoney(summary.monthlyMinor)}/month (${summary.count} × ${formatMoney(unit)}, excl. tax) — billed monthly via Stripe. Cancel anytime.`}
          confirmLabel="Continue to Stripe"
          variant="primary"
          isPending={checkout.isPending}
          onConfirm={proceed}
          onCancel={() => !checkout.isPending && setConfirming(false)}
        />
      )}
    </Card>
  );
}
