"use client";

import { useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { billingErrorMessage } from "../billing-errors";
import type { ProtectIntent } from "../api/billing.api";
import {
  useCancelProtectIntent,
  useConfirmProtectIntent,
  useProtectIntent,
  useRetryProtectIntent,
} from "../use-billing";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reads ?quantity=updated&intent=<id> (appended by the payment page return URL). */
function useReturnedIntentId(): string | null {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const v = q.get("intent");
    setId(q.get("quantity") === "updated" && v && UUID_RE.test(v) ? v : null);
  }, []);
  return id;
}

/** Customer-safe reason for a failed activation (the backend only ever sends a code). */
export function activationFailureText(intent: ProtectIntent): string {
  switch (intent.failureCode) {
    case "DOMAIN_NOT_ELIGIBLE":
      return `${intent.domainName} is no longer a verified domain in this workspace.`;
    case "DOMAIN_NOT_FOUND":
      return `${intent.domainName} could not be found in this workspace.`;
    case "NO_PROTECTED_CAPACITY":
      return "All protected-domain slots are in use.";
    case "NOT_ALLOWED":
      return "The person who selected this domain can no longer switch it on.";
    default:
      return "Something went wrong while switching it on.";
  }
}

/**
 * Reports an extra protected domain that is being paid for, switched on, or failed to switch on.
 * Everything shown comes from the backend; nothing here treats the redirect as proof of payment.
 */
export function ProtectIntentBanner({
  workspaceId,
  enabled,
  isOwner,
}: Readonly<{ workspaceId: string; enabled: boolean; isOwner: boolean }>) {
  const returnedId = useReturnedIntentId();
  const query = useProtectIntent(workspaceId, {
    enabled,
    returnedFromPayment: returnedId !== null,
  });
  const confirm = useConfirmProtectIntent(workspaceId);
  const retry = useRetryProtectIntent(workspaceId);
  const cancel = useCancelProtectIntent(workspaceId);
  const confirmed = useRef<string | null>(null);

  // Browser return: ask the backend to re-read the payment once. The webhook may already have
  // done it; the backend makes the repeat a no-op.
  useEffect(() => {
    if (!returnedId || !enabled || !isOwner) return;
    if (confirmed.current === returnedId) return;
    confirmed.current = returnedId;
    confirm.mutate(returnedId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per returned intent id
  }, [returnedId, enabled, isOwner]);

  const intent = query.data?.intent ?? null;
  if (!enabled || !intent) {
    return confirm.isError && returnedId ? (
      <Alert variant="error" title="Could not confirm the payment yet">
        {billingErrorMessage(confirm.error)} We keep checking automatically.
      </Alert>
    ) : null;
  }

  switch (intent.status) {
    case "ACTIVATED":
      return (
        <Alert variant="success" title="Protection is on">
          {intent.domainName} is now protected.
        </Alert>
      );
    case "ACTIVATION_FAILED":
      return (
        <Alert
          variant="error"
          title={`Payment succeeded, but ${intent.domainName} is not protected yet`}
        >
          {activationFailureText(intent)} Your extra protected-domain slot is
          already paid for, so retrying will not charge you again.
          {retry.isError && (
            <span className="mt-1 block">{billingErrorMessage(retry.error)}</span>
          )}
          {isOwner && (
            <span className="mt-2 block">
              <Button
                size="sm"
                variant="secondary"
                loading={retry.isPending}
                disabled={retry.isPending}
                onClick={() => retry.mutate(intent.id)}
              >
                Retry switching on {intent.domainName}
              </Button>
            </span>
          )}
        </Alert>
      );
    case "ACTIVATING":
      return (
        <Alert variant="info" title="Payment received">
          Switching on protection for {intent.domainName}…
        </Alert>
      );
    case "AWAITING_PAYMENT":
      return intent.paid ? (
        <Alert variant="info" title="Payment received">
          Switching on protection for {intent.domainName}…
        </Alert>
      ) : (
        <Alert variant="info" title="Waiting for payment">
          {returnedId
            ? "We have not received confirmation from Stripe yet. This usually takes a few seconds."
            : `Complete the payment on Stripe to protect ${intent.domainName}.`}{" "}
          Nothing is switched on until Stripe confirms the payment.
          {cancel.isError && (
            <span className="mt-1 block">{billingErrorMessage(cancel.error)}</span>
          )}
          {isOwner && (
            <span className="mt-2 block">
              <Button
                size="sm"
                variant="secondary"
                loading={cancel.isPending}
                disabled={cancel.isPending}
                onClick={() => cancel.mutate(intent.id)}
              >
                Cancel request
              </Button>
            </span>
          )}
        </Alert>
      );
    default:
      return null;
  }
}
