"use client";

import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button, getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SkeletonRows } from "@/components/ui/skeleton";
import { apiRequest } from "@/lib/api/client";
import { cn } from "@/lib/utils/cn";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { changeProtectedQuantity } from "../api/billing.api";
import { usePricing } from "../api/pricing.api";
import { isSafeCheckoutUrl } from "../safe-url";
import { billingErrorMessage } from "../billing-errors";
import {
  PROTECTION_LABEL,
  SUBSCRIPTION_STATUS_LABEL,
  deriveProtectionState,
  type DomainProtectionState,
} from "../billing-state";
import { useEntitlements } from "../use-billing";
import { ProtectIntentBanner } from "./protect-intent-banner";
import { ProtectRequiredNotice } from "./protect-required-notice";

/** The domain list is fetched with limit=100; the page shows a note when this cap is reached. */
export const DOMAIN_LIST_CAP = 100;

export interface PanelDomain {
  id: string;
  name: string;
  isVerified: boolean;
}

interface MonitoringFacts {
  enabled: boolean;
  active: boolean;
}

const TONE: Record<DomainProtectionState, string> = {
  MANUAL_ONLY: "bg-surface-muted text-on-surface-subtle",
  PROTECTED: "bg-pass-container text-on-pass-container",
  PENDING_ACTIVATION: "bg-warn-container text-on-warn-container",
  PAUSED: "bg-warn-container text-on-warn-container",
  UNAVAILABLE: "bg-error-container text-on-error-container",
};

export function ProtectionBadge({
  state,
}: Readonly<{ state: DomainProtectionState }>) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-caption font-semibold",
        TONE[state],
      )}
    >
      {PROTECTION_LABEL[state]}
    </span>
  );
}

type Pending = { domain: PanelDomain; kind: "add" | "remove" };

/** Pure description of what confirming a change does, derived only from backend numbers. */
export function describeProtectionChange(args: {
  kind: "add" | "remove";
  tier: "FREE" | "PROTECT";
  quantity: number;
  protectedCount: number;
  isOwner: boolean;
  /**
   * Hard backend limit on protected domains per workspace (from the pricing API). When it is
   * unknown (not loaded, NaN) the local check is skipped and the backend error is surfaced.
   */
  maxQuantity?: number;
}): { blocked: string | null; needsQuantityIncrease: boolean; text: string } {
  const {
    kind,
    tier,
    quantity,
    protectedCount,
    isOwner,
    maxQuantity = Number.NaN,
  } = args;
  if (kind === "remove") {
    return {
      blocked: null,
      needsQuantityIncrease: false,
      text: `Monitoring, automatic fake-email monitoring and alerts stop for this domain. Your history and reports are kept. The subscription quantity stays at ${quantity} until the workspace owner changes it on the billing page.`,
    };
  }
  if (tier !== "PROTECT") {
    return {
      blocked:
        "Protect is not active for this workspace. Start Protect on the billing page first.",
      needsQuantityIncrease: false,
      text: "",
    };
  }
  if (protectedCount < quantity) {
    return {
      blocked: null,
      needsQuantityIncrease: false,
      text: `This domain will use one of your protected-domain slots (${protectedCount} → ${protectedCount + 1} of ${quantity}). The subscription quantity does not change.`,
    };
  }
  if (Number.isFinite(maxQuantity) && quantity + 1 > maxQuantity) {
    return {
      blocked: `A workspace can protect at most ${maxQuantity} domains.`,
      needsQuantityIncrease: false,
      text: "",
    };
  }
  if (!isOwner) {
    return {
      blocked: `All ${quantity} protected-domain slots are in use. Only the workspace owner can increase the quantity.`,
      needsQuantityIncrease: true,
      text: "",
    };
  }
  return {
    blocked: null,
    needsQuantityIncrease: true,
    text: `All ${quantity} protected-domain slots are in use. Confirming changes the subscription quantity from ${quantity} to ${quantity + 1}, which changes your bill. The exact amount is determined by your payment provider.`,
  };
}

/** Thrown when the quantity was raised (APPLIED) but enabling monitoring for the domain failed. */
export class EnableAfterIncreaseError extends Error {
  constructor(
    readonly domain: PanelDomain,
    readonly quantity: number,
    readonly cause: unknown,
  ) {
    super("Enable failed after quantity increase");
    this.name = "EnableAfterIncreaseError";
  }
}

export function WorkspaceProtectionPanel({
  domains,
  savedTotal,
}: Readonly<{ domains: PanelDomain[]; savedTotal: number }>) {
  const { activeWorkspace, role, canEdit, canManageWorkspace } =
    useActiveWorkspace();
  const workspaceId = activeWorkspace?.id ?? null;
  const qc = useQueryClient();
  const entitlementsQuery = useEntitlements(workspaceId);
  const e = entitlementsQuery.data;
  const { pricing } = usePricing();
  const [pending, setPending] = useState<Pending | null>(null);
  const [retryEnable, setRetryEnable] = useState<{
    domain: PanelDomain;
    quantity: number;
  } | null>(null);
  const [message, setMessage] = useState<{
    kind: "success" | "info" | "error";
    text: string;
  } | null>(null);

  const cappedAt = DOMAIN_LIST_CAP;
  const monitoringQueries = useQueries({
    queries: domains.map((d) => ({
      queryKey: ["protection-monitoring", workspaceId, d.id],
      queryFn: () => apiRequest<MonitoringFacts>(`/domains/${d.id}/monitoring`),
      enabled: Boolean(workspaceId) && d.isVerified,
      staleTime: 15_000,
    })),
  });

  const rows = domains.map((d, i) => {
    const mon = monitoringQueries[i]?.data;
    return {
      domain: d,
      state: deriveProtectionState(e, {
        isVerified: d.isVerified,
        monitoring: mon,
      }),
      loading: d.isVerified && monitoringQueries[i]?.isLoading,
    };
  });
  const protectedCount = rows.filter(
    (r) => r.state === "PROTECTED" || r.state === "PAUSED",
  ).length;
  const manualCount = rows.filter(
    (r) => r.state === "MANUAL_ONLY" || r.state === "PENDING_ACTIVATION",
  ).length;
  const isOwner = role === "OWNER";

  const change = useMutation({
    mutationFn: async ({
      domain,
      kind,
      increaseTo,
    }: Pending & { increaseTo: number | null }) => {
      if (kind === "remove") {
        await apiRequest(`/domains/${domain.id}/monitoring`, {
          method: "DELETE",
        });
        return null;
      }
      let quantityRaised = false;
      if (increaseTo !== null && workspaceId) {
        // The domain id travels with the request so the server remembers WHICH domain this extra
        // slot is for and switches exactly that one on once Stripe confirms the payment.
        const res = await changeProtectedQuantity(
          workspaceId,
          increaseTo,
          domain.id,
        );
        if (res.quantityChange?.status === "REQUIRES_PAYMENT") {
          // Not paid yet: do not enable protection. Send the owner to pay the invoice.
          // The server has stored the selected domain; it is never held only in this page.
          return { paymentUrl: res.quantityChange.paymentUrl };
        }
        quantityRaised = true;
      }
      try {
        await apiRequest(`/domains/${domain.id}/monitoring/enable`, {
          method: "POST",
        });
      } catch (err) {
        if (quantityRaised && increaseTo !== null)
          throw new EnableAfterIncreaseError(domain, increaseTo, err);
        throw err;
      }
      return null;
    },
    onSuccess: (d, v) => {
      setRetryEnable(null);
      if (d) {
        const ok = isSafeCheckoutUrl(d.paymentUrl);
        setMessage({
          kind: ok ? "info" : "error",
          text: ok
            ? `Confirm and pay the prorated amount on Stripe for the extra protected domain. Redirecting you to Stripe; protection for ${v.domain.name} starts automatically once Stripe confirms the payment.`
            : "The extra protected domain needs confirmation on Stripe, but no confirmation page is available. Please try again or open Manage billing.",
        });
        setPending(null);
        if (ok) window.location.assign(d.paymentUrl as string);
        return;
      }
      setMessage({
        kind: "success",
        text:
          v.kind === "add"
            ? `${v.domain.name} is now protected.`
            : `Protection removed from ${v.domain.name}.`,
      });
      setPending(null);
    },
    onError: (err) => {
      if (err instanceof EnableAfterIncreaseError) {
        setRetryEnable({ domain: err.domain, quantity: err.quantity });
        setMessage({
          kind: "error",
          text: `Quantity was increased to ${err.quantity} but ${err.domain.name} was not enabled: ${billingErrorMessage(err.cause)} Your subscription already includes the extra slot, so you can retry enabling this domain without any further charge.`,
        });
      } else {
        setRetryEnable(null);
        setMessage({ kind: "error", text: billingErrorMessage(err) });
      }
      setPending(null);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["protection-monitoring"] });
      void qc.invalidateQueries({ queryKey: ["monitoring"] });
      void qc.invalidateQueries({ queryKey: ["billing"] });
    },
  });

  if (!workspaceId) return null;
  if (entitlementsQuery.isLoading) {
    return (
      <Card>
        <SkeletonRows rows={3} label="Loading protection status" />
      </Card>
    );
  }
  if (entitlementsQuery.isError || !e) {
    return (
      <Alert variant="error" title="Protection status unavailable">
        We could not load this workspace&apos;s protection status. Your domains,
        scans and reports are unaffected.
      </Alert>
    );
  }

  const quantity = e.protectedDomainQuantity;
  const description = pending
    ? describeProtectionChange({
        kind: pending.kind,
        tier: e.tier,
        quantity,
        protectedCount,
        isOwner,
        maxQuantity: pricing.protect.maxDomains,
      })
    : null;
  const sub = e.subscription;

  return (
    <section aria-labelledby="protection-heading" className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2
              id="protection-heading"
              className="flex items-center gap-2 text-h3 font-semibold text-on-surface"
            >
              <ShieldCheck
                className="h-5 w-5 text-primary"
                aria-hidden="true"
              />
              Protection in {activeWorkspace?.name}
            </h2>
            <p className="mt-1 text-body-sm text-on-surface-muted">
              Saved domains can all be scanned manually. Only the domains you
              choose to protect are monitored and billed.
            </p>
          </div>
          <Link
            href="/dashboard/billing"
            className={getButtonClassName("secondary", "sm")}
          >
            {e.tier === "PROTECT" ? "Manage Protect" : "About Protect"}
          </Link>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat
            label="Saved domains"
            value={`${savedTotal} of ${e.maxSavedDomains}`}
          />
          <Stat
            label="Protected domains"
            value={`${protectedCount}${e.tier === "PROTECT" ? ` of ${quantity}` : ""}`}
          />
          <Stat label="Manual scan only" value={String(manualCount)} />
          <Stat
            label="Subscription"
            value={sub ? SUBSCRIPTION_STATUS_LABEL[sub.status] : "None (Free)"}
          />
        </dl>
        {savedTotal >= e.maxSavedDomains && (
          <p className="mt-3 text-body-sm text-on-surface-subtle" role="status">
            This workspace has reached its saved-domain limit. Remove a domain
            to add another.
          </p>
        )}
      </Card>

      {sub?.inGracePeriod && (
        <Alert variant="warning" title="Payment past due">
          Protect features stay on until the grace period ends
          {sub.accessEndsAt
            ? ` on ${new Date(sub.accessEndsAt).toLocaleDateString()}`
            : ""}
          . Update the payment to avoid interruption.
        </Alert>
      )}
      {e.tier !== "PROTECT" && (
        <ProtectRequiredNotice
          workspaceId={workspaceId}
          feature="Ongoing monitoring"
          benefit="Protect adds scheduled monitoring, automatic fake-email monitoring, look-alike website alerts and security alerts for the domains you choose."
        />
      )}
      <ProtectIntentBanner
        workspaceId={workspaceId}
        enabled={canManageWorkspace}
        isOwner={isOwner}
      />
      {message && (
        <Alert variant={message.kind}>
          {message.text}
          {retryEnable && (
            <span className="mt-2 block">
              <Button
                size="sm"
                variant="secondary"
                loading={change.isPending}
                disabled={change.isPending}
                onClick={() =>
                  change.mutate({
                    domain: retryEnable.domain,
                    kind: "add",
                    increaseTo: null,
                  })
                }
              >
                Retry enabling {retryEnable.domain.name}
              </Button>
            </span>
          )}
        </Alert>
      )}
      {savedTotal > domains.length && (
        <Alert variant="info" title="Showing the first domains only">
          This list shows {domains.length} of your {savedTotal} saved domains.
          Domains beyond the first {cappedAt} are not listed here yet.
        </Alert>
      )}

      <Card padding="none">
        <ul className="divide-y divide-outline-subtle">
          {rows.length === 0 && (
            <li className="p-4 text-body-sm text-on-surface-muted">
              Add a domain to choose what to protect.
            </li>
          )}
          {rows.map(({ domain, state, loading }) => (
            <li
              key={domain.id}
              className="flex flex-wrap items-center justify-between gap-3 p-4"
            >
              <div className="min-w-0">
                <p className="break-all font-mono text-body-sm font-semibold text-on-surface">
                  {domain.name}
                </p>
                <div className="mt-1">
                  {loading ? (
                    <span className="text-caption text-on-surface-muted">
                      Checking…
                    </span>
                  ) : (
                    <ProtectionBadge state={state} />
                  )}
                </div>
              </div>
              {canEdit && domain.isVerified && !loading && (
                <div className="shrink-0">
                  {state === "MANUAL_ONLY" ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setPending({ domain, kind: "add" })}
                      disabled={change.isPending}
                    >
                      Select for Protect
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setPending({ domain, kind: "remove" })}
                      disabled={change.isPending}
                    >
                      Remove from Protect
                    </Button>
                  )}
                </div>
              )}
              {!domain.isVerified && (
                <span className="text-caption text-on-surface-muted">
                  Verify ownership to enable protection
                </span>
              )}
            </li>
          ))}
        </ul>
      </Card>

      <ConfirmDialog
        open={Boolean(pending)}
        title={
          pending?.kind === "add"
            ? `Protect ${pending.domain.name}?`
            : `Remove ${pending?.domain.name} from Protect?`
        }
        description={description?.blocked ?? description?.text ?? ""}
        confirmLabel={
          description?.blocked
            ? "Close"
            : pending?.kind === "add"
              ? "Confirm and protect"
              : "Remove protection"
        }
        variant={pending?.kind === "remove" ? "danger" : "primary"}
        isPending={change.isPending}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          if (!pending || !description) return;
          if (description.blocked) {
            setPending(null);
            return;
          }
          change.mutate({
            ...pending,
            increaseTo: description.needsQuantityIncrease ? quantity + 1 : null,
          });
        }}
      >
        {pending?.kind === "remove" && (
          <p className="mt-2 text-body-sm">
            <Link
              href="/dashboard/billing"
              className="font-medium text-primary underline"
            >
              Go to billing to change the subscription quantity
            </Link>
          </p>
        )}
      </ConfirmDialog>
    </section>
  );
}

function Stat({ label, value }: Readonly<{ label: string; value: string }>) {
  return (
    <div className="rounded-lg bg-surface-subtle p-3">
      <dt className="text-caption text-on-surface-muted">{label}</dt>
      <dd className="mt-0.5 text-body font-semibold text-on-surface">
        {value}
      </dd>
    </div>
  );
}
