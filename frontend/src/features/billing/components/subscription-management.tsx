"use client";

import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { WorkspaceEntitlements } from "../api/billing.api";
import { billingErrorMessage } from "../billing-errors";
import { formatDate } from "../billing-state";
import {
  useCancelProtect,
  useCancelProtectNow,
  usePortalSession,
  useReactivateProtect,
} from "../use-billing";
import { isSafeCheckoutUrl } from "./workspace-billing";

type Action = "reactivate" | "cancel" | "cancelNow";
type CancelTiming = "periodEnd" | "immediate";

/**
 * OWNER-only subscription controls: Stripe Customer Portal, reactivation of a scheduled
 * cancellation, and consolidated cancellation (at period end or immediately).
 */
export function SubscriptionManagement({
  workspaceId,
  e,
  paymentsAvailable = true,
}: Readonly<{
  workspaceId: string;
  e: WorkspaceEntitlements;
  paymentsAvailable?: boolean;
}>) {
  const sub = e.subscription;
  const portal = usePortalSession(workspaceId);
  const reactivate = useReactivateProtect(workspaceId);
  const cancelAtPeriodEnd = useCancelProtect(workspaceId);
  const cancelNow = useCancelProtectNow(workspaceId);
  const [confirming, setConfirming] = useState<Action | null>(null);
  const [cancelTiming, setCancelTiming] = useState<CancelTiming>("periodEnd");
  const [result, setResult] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  if (!sub || sub.status === "CANCELED" || sub.status === "INCOMPLETE_EXPIRED")
    return null;
  const busy =
    portal.isPending ||
    reactivate.isPending ||
    cancelAtPeriodEnd.isPending ||
    cancelNow.isPending;
  const actionsDisabled = busy || !paymentsAvailable;
  const fail = (err: unknown) => {
    setResult({ kind: "error", text: billingErrorMessage(err) });
    setConfirming(null);
  };

  const openPortal = () =>
    portal.mutate(undefined, {
      onSuccess: ({ url }) => {
        if (isSafeCheckoutUrl(url)) window.location.assign(url);
        else
          fail(new Error("The payment provider returned an invalid address."));
      },
      onError: fail,
    });

  const confirm = () => {
    if (busy || !confirming) return;
    if (confirming === "reactivate") {
      reactivate.mutate(undefined, {
        onSuccess: () => {
          setResult({
            kind: "success",
            text: "Cancellation removed. Protect will renew as normal.",
          });
          setConfirming(null);
        },
        onError: fail,
      });
    } else if (confirming === "cancel" && cancelTiming === "periodEnd") {
      cancelAtPeriodEnd.mutate(undefined, {
        onSuccess: () => {
          setResult({
            kind: "success",
            text: "Cancellation scheduled for the end of the paid period.",
          });
          setConfirming(null);
        },
        onError: fail,
      });
    } else {
      cancelNow.mutate(undefined, {
        onSuccess: () => {
          setResult({
            kind: "success",
            text: "The subscription was cancelled. Protect is no longer active.",
          });
          setConfirming(null);
        },
        onError: fail,
      });
    }
  };

  const end = formatDate(sub.currentPeriodEnd);
  const dialogTitle =
    confirming === "reactivate"
      ? "Reactivate Protect?"
      : confirming === "cancelNow"
        ? "Cancel Protect immediately?"
        : "Cancel Protect?";
  const dialogDescription =
    confirming === "reactivate"
      ? `The scheduled cancellation is removed and Protect renews${end ? ` on ${end}` : ""}.`
      : confirming === "cancelNow"
        ? "Protect ends now. Monitoring, automatic fake-email monitoring and alerts stop immediately. Reports and history are kept. No automatic refund is issued for the unused part of the period."
        : "Choose when Protect should end. Reports and history are kept either way.";
  const dialogConfirmLabel =
    confirming === "reactivate"
      ? "Reactivate"
      : confirming === "cancelNow" || cancelTiming === "immediate"
        ? "Cancel immediately"
        : "Cancel at period end";

  return (
    <Card>
      <h2 className="text-h3 font-semibold text-on-surface">
        Subscription management
      </h2>
      <p className="mt-1 text-body-sm text-on-surface-muted">
        Update your card, view invoices and receipts, or change how this
        subscription ends.
      </p>
      {result && (
        <Alert variant={result.kind} className="mt-3">
          {result.text}
        </Alert>
      )}
      <div className="mt-4 flex flex-wrap gap-3">
        <Button
          variant="secondary"
          onClick={openPortal}
          loading={portal.isPending}
          disabled={actionsDisabled}
        >
          <ExternalLink className="h-4 w-4" aria-hidden="true" />
          Manage payment method and invoices
        </Button>
        {sub.cancelAtPeriodEnd ? (
          <>
            <Button
              onClick={() => setConfirming("reactivate")}
              disabled={actionsDisabled}
            >
              Reactivate subscription
            </Button>
            <Button
              variant="danger"
              onClick={() => setConfirming("cancelNow")}
              disabled={actionsDisabled}
            >
              Cancel immediately
            </Button>
          </>
        ) : (
          <Button
            variant="danger"
            onClick={() => {
              setCancelTiming("periodEnd");
              setConfirming("cancel");
            }}
            disabled={actionsDisabled}
          >
            Cancel subscription
          </Button>
        )}
      </div>
      <p className="mt-2 text-caption text-on-surface-muted">
        {sub.cancelAtPeriodEnd
          ? "Cancellation is scheduled for the end of the paid period. You can reactivate it or end Protect immediately."
          : "You can cancel at the end of the paid period or stop protection immediately."}
      </p>
      <ConfirmDialog
        open={confirming !== null}
        title={dialogTitle}
        description={dialogDescription}
        confirmLabel={dialogConfirmLabel}
        variant={confirming === "reactivate" ? "primary" : "danger"}
        isPending={busy}
        onConfirm={confirm}
        onCancel={() => !busy && setConfirming(null)}
      >
        {confirming === "cancel" && (
          <fieldset className="mt-4 space-y-2.5">
            <legend className="sr-only">Cancellation timing</legend>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-outline p-3 text-left hover:bg-surface-subtle">
              <input
                type="radio"
                name="cancel-timing"
                value="periodEnd"
                checked={cancelTiming === "periodEnd"}
                onChange={() => setCancelTiming("periodEnd")}
                disabled={busy}
                className="mt-0.5"
              />
              <div>
                <div className="text-body-sm font-medium text-on-surface">
                  Cancel at end of paid period
                </div>
                <div className="text-caption text-on-surface-muted">
                  Protect stays active until{" "}
                  {end ?? "the end of the paid period"}, then ends.
                </div>
              </div>
            </label>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-outline p-3 text-left hover:bg-surface-subtle">
              <input
                type="radio"
                name="cancel-timing"
                value="immediate"
                checked={cancelTiming === "immediate"}
                onChange={() => setCancelTiming("immediate")}
                disabled={busy}
                className="mt-0.5"
              />
              <div>
                <div className="text-body-sm font-medium text-on-surface">
                  Cancel immediately
                </div>
                <div className="text-caption text-on-surface-muted">
                  Monitoring, automatic fake-email monitoring and alerts stop now.
                  No automatic refund is issued.
                </div>
              </div>
            </label>
          </fieldset>
        )}
      </ConfirmDialog>
    </Card>
  );
}
