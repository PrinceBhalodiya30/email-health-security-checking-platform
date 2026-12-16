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
  useCancelProtectNow,
  usePortalSession,
  useReactivateProtect,
} from "../use-billing";
import { isSafeCheckoutUrl } from "./workspace-billing";

type Action = "reactivate" | "cancelNow";

/**
 * OWNER-only subscription controls: Stripe Customer Portal, reactivation of a scheduled
 * cancellation, and immediate cancellation. Every outcome comes from the backend response.
 */
export function SubscriptionManagement({
  workspaceId,
  e,
}: Readonly<{ workspaceId: string; e: WorkspaceEntitlements }>) {
  const sub = e.subscription;
  const portal = usePortalSession(workspaceId);
  const reactivate = useReactivateProtect(workspaceId);
  const cancelNow = useCancelProtectNow(workspaceId);
  const [confirming, setConfirming] = useState<Action | null>(null);
  const [result, setResult] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  if (!sub || sub.status === "CANCELED" || sub.status === "INCOMPLETE_EXPIRED")
    return null;
  const busy = portal.isPending || reactivate.isPending || cancelNow.isPending;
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
          disabled={busy}
        >
          <ExternalLink className="h-4 w-4" aria-hidden="true" />
          Manage payment method and invoices
        </Button>
        {sub.cancelAtPeriodEnd && (
          <Button onClick={() => setConfirming("reactivate")} disabled={busy}>
            Reactivate subscription
          </Button>
        )}
        <Button
          variant="danger"
          onClick={() => setConfirming("cancelNow")}
          disabled={busy}
        >
          Cancel immediately
        </Button>
      </div>
      <p className="mt-2 text-caption text-on-surface-muted">
        Cancelling at the end of the paid period is above. Immediate
        cancellation stops protection now and does not issue an automatic
        refund.
      </p>
      <ConfirmDialog
        open={confirming !== null}
        title={
          confirming === "reactivate"
            ? "Reactivate Protect?"
            : "Cancel Protect immediately?"
        }
        description={
          confirming === "reactivate"
            ? `The scheduled cancellation is removed and Protect renews${end ? ` on ${end}` : ""}.`
            : "Protect ends now. Monitoring, continuous DMARC processing and alerts stop immediately. Reports and history are kept. No automatic refund is issued for the unused part of the period."
        }
        confirmLabel={
          confirming === "reactivate" ? "Reactivate" : "Cancel immediately"
        }
        variant={confirming === "reactivate" ? "primary" : "danger"}
        isPending={busy}
        onConfirm={confirm}
        onCancel={() => !busy && setConfirming(null)}
      />
    </Card>
  );
}
