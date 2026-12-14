"use client";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
DomainVerificationStatusResponse
} from "@/features/protection/api/protection.api";
import {
Check,
CheckCircle2,
Copy,
ShieldCheck
} from "lucide-react";
import { useState } from "react";

import { ChallengeResponse,DomainDetail,VerifyResponse } from "./types";

export function getChallengeButtonLabel(
  isPending: boolean,
  hasChallenge: boolean,
): string {
  if (isPending) return "Generating...";
  return hasChallenge ? "Regenerate TXT Challenge" : "Generate TXT Challenge";
}

export function ChallengeInstructionsBox({
  challenge,
  copiedKey,
  onCopy,
  isVerifying,
  onVerifyNow,
  canEdit,
}: Readonly<{
  challenge: ChallengeResponse;
  copiedKey: string | null;
  onCopy: (key: string, val: string) => void;
  isVerifying: boolean;
  onVerifyNow: () => void;
  canEdit: boolean;
}>) {
  return (
    <div className="space-y-3 rounded-xl border border-outline-subtle bg-surface-subtle p-4">
      <div>
        <p className="text-caption font-semibold uppercase text-on-surface-muted">
          1. TXT Record Name (Host)
        </p>
        <div className="mt-1 flex items-center justify-between gap-2 rounded border border-outline bg-surface px-3 py-2 font-mono text-caption">
          <span>{challenge.txtName}</span>
          <button
            type="button"
            onClick={() => onCopy("name", challenge.txtName)}
            className="text-on-surface-muted hover:text-on-surface cursor-pointer"
          >
            {copiedKey === "name" ? (
              <Check className="h-3.5 w-3.5 text-pass" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>
      <div>
        <p className="text-caption font-semibold uppercase text-on-surface-muted">
          2. TXT Record Value
        </p>
        <div className="mt-1 flex items-center justify-between gap-2 rounded border border-outline bg-surface px-3 py-2 font-mono text-caption">
          <span className="break-all">{challenge.txtValue}</span>
          <button
            type="button"
            onClick={() => onCopy("val", challenge.txtValue)}
            className="text-on-surface-muted hover:text-on-surface cursor-pointer"
          >
            {copiedKey === "val" ? (
              <Check className="h-3.5 w-3.5 text-pass" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <span className="text-caption text-on-surface-muted">
          Expires: {new Date(challenge.expiresAt).toLocaleString()}
        </span>
        {canEdit && (
          <Button size="sm" onClick={onVerifyNow} disabled={isVerifying}>
            {isVerifying ? "Checking DNS..." : "Verify DNS Now"}
          </Button>
        )}
      </div>
    </div>
  );
}

export function VerificationCard({
  dom,
  ver,
  challenge,
  verifyMsg,
  isIssuing,
  isVerifying,
  onIssueChallenge,
  onVerifyNow,
  canEdit,
}: Readonly<{
  dom: DomainDetail | undefined;
  ver: DomainVerificationStatusResponse | undefined;
  challenge: ChallengeResponse | null;
  verifyMsg: VerifyResponse | null;
  isIssuing: boolean;
  isVerifying: boolean;
  onIssueChallenge: () => void;
  onVerifyNow: () => void;
  canEdit: boolean;
}>) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);

  const copyValue = async (key: string, val: string) => {
    setCopyError(null);
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      setCopyError("Unable to copy to clipboard. Copy the value manually.");
    }
  };

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
          <h2 className="text-h3 font-semibold text-on-surface">
            DNS TXT Domain Ownership Verification
          </h2>
        </div>
        {canEdit && !dom?.isVerified && (
          <Button size="sm" onClick={onIssueChallenge} disabled={isIssuing}>
            {getChallengeButtonLabel(
              isIssuing,
              Boolean(challenge || ver?.hasActiveChallenge),
            )}
          </Button>
        )}
      </div>

      {copyError && (
        <p role="alert" className="mt-2 text-caption text-error">
          {copyError}
        </p>
      )}
      <VerificationStatusContent
        isVerified={Boolean(dom?.isVerified)}
        verifiedAt={dom?.verifiedAt ?? null}
        ver={ver}
        challenge={challenge}
        verifyMsg={verifyMsg}
        copiedKey={copiedKey}
        onCopy={copyValue}
        isVerifying={isVerifying}
        onVerifyNow={onVerifyNow}
        canEdit={canEdit}
      />
    </Card>
  );
}

export function VerificationStatusContent({
  isVerified,
  verifiedAt,
  ver,
  challenge,
  verifyMsg,
  copiedKey,
  onCopy,
  isVerifying,
  onVerifyNow,
  canEdit,
}: Readonly<{
  isVerified: boolean;
  verifiedAt: string | null;
  ver: DomainVerificationStatusResponse | undefined;
  challenge: ChallengeResponse | null;
  verifyMsg: VerifyResponse | null;
  copiedKey: string | null;
  onCopy: (key: string, value: string) => void;
  isVerifying: boolean;
  onVerifyNow: () => void;
  canEdit: boolean;
}>) {
  if (isVerified) {
    return (
      <div className="mt-4 space-y-2">
        <div className="flex items-center gap-2 rounded-lg border border-pass/30 bg-pass-container p-3.5 text-body-sm text-on-pass-container">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            Ownership verified via live DNS TXT lookup
            {verifiedAt ? ` on ${new Date(verifiedAt).toLocaleString()}` : ""}.
            Monitoring and DMARC analytics are unlocked.
          </span>
        </div>
        {ver && (
          <p className="text-caption text-on-surface-muted">
            Status:{" "}
            <span className="font-mono font-semibold text-on-surface">
              {ver.verificationStatus}
            </span>
            {ver.lastCheckedAt
              ? ` · Last checked ${new Date(ver.lastCheckedAt).toLocaleString()}`
              : ""}
            {ver.failureCount > 0
              ? ` · Consecutive lookup misses: ${ver.failureCount}`
              : ""}
            {ver.graceUntil
              ? ` · Grace until ${new Date(ver.graceUntil).toLocaleString()}`
              : ""}
          </p>
        )}
      </div>
    );
  }

  return (
    <UnverifiedDomainContent
      ver={ver}
      challenge={challenge}
      verifyMsg={verifyMsg}
      copiedKey={copiedKey}
      onCopy={onCopy}
      isVerifying={isVerifying}
      onVerifyNow={onVerifyNow}
      canEdit={canEdit}
    />
  );
}

export function UnverifiedDomainContent({
  ver,
  challenge,
  verifyMsg,
  copiedKey,
  onCopy,
  isVerifying,
  onVerifyNow,
  canEdit,
}: Readonly<{
  ver: DomainVerificationStatusResponse | undefined;
  challenge: ChallengeResponse | null;
  verifyMsg: VerifyResponse | null;
  copiedKey: string | null;
  onCopy: (key: string, value: string) => void;
  isVerifying: boolean;
  onVerifyNow: () => void;
  canEdit: boolean;
}>) {
  const activeChallengeWithoutDetails = !challenge && ver?.hasActiveChallenge;
  return (
    <div className="mt-4 space-y-4">
      <p className="text-body-sm text-on-surface-subtle">
        Signing in proves inbox access only. Publish a DNS TXT record on your
        domain to prove control before enabling continuous monitoring or DMARC
        ingestion.
      </p>
      {ver && (
        <div className="flex flex-wrap items-center gap-2 text-caption text-on-surface-muted">
          <span>Verification status:</span>
          <span className="font-mono font-semibold text-on-surface">
            {ver.verificationStatus}
          </span>
          {ver.hasActiveChallenge && ver.challengeExpiresAt && (
            <span>
              · Active challenge expires{" "}
              {new Date(ver.challengeExpiresAt).toLocaleString()}
            </span>
          )}
        </div>
      )}

      {challenge && (
        <ChallengeInstructionsBox
          challenge={challenge}
          copiedKey={copiedKey}
          onCopy={onCopy}
          isVerifying={isVerifying}
          onVerifyNow={onVerifyNow}
          canEdit={canEdit}
        />
      )}

      {activeChallengeWithoutDetails && ver && (
        <div className="space-y-3 rounded-xl border border-outline-subtle bg-surface-subtle p-4">
          <div>
            <p className="text-caption font-semibold uppercase text-on-surface-muted">
              Active TXT Record Name (Host)
            </p>
            <div className="mt-1 flex items-center justify-between gap-2 rounded border border-outline bg-surface px-3 py-2 font-mono text-caption">
              <span>{ver.txtName}</span>
              <button
                type="button"
                onClick={() => onCopy("name", ver.txtName)}
                className="text-on-surface-muted hover:text-on-surface cursor-pointer"
              >
                {copiedKey === "name" ? (
                  <Check className="h-3.5 w-3.5 text-pass" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>
          <p className="text-caption text-on-surface-subtle">
            {canEdit
              ? "An active verification challenge is already waiting. If you already published the TXT record in DNS, click Verify DNS Now. If you need a new token, regenerate the TXT challenge above."
              : "An active verification challenge is already waiting. A workspace member with edit access can verify it or generate a new challenge."}
          </p>
          {canEdit && <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-caption text-on-surface-muted">
              {ver.challengeExpiresAt
                ? `Expires: ${new Date(ver.challengeExpiresAt).toLocaleString()}`
                : ""}
            </span>
            <Button size="sm" onClick={onVerifyNow} disabled={isVerifying}>
              {isVerifying ? "Checking DNS..." : "Verify DNS Now"}
            </Button>
          </div>}
        </div>
      )}

      {verifyMsg && (
        <div
          className={`rounded-lg border p-3 text-body-sm ${
            verifyMsg.verified
              ? "border-pass/30 bg-pass-container text-on-pass-container"
              : "border-warn/30 bg-warn-container text-on-warn-container"
          }`}
        >
          <strong>{verifyMsg.status}:</strong> {verifyMsg.message}
        </div>
      )}
    </div>
  );
}

