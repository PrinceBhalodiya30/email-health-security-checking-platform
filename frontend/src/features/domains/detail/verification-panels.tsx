"use client";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  GuidedDnsStep,
  type DnsGuidance,
} from "@/features/dns-guidance/guided-dns-step";
import { humanizeEnum } from "@/features/notifications/alert-labels";
import {
  DomainVerificationStatusResponse
} from "@/features/protection/api/protection.api";
import { apiRequest } from "@/lib/api/client";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, ShieldCheck } from "lucide-react";
import { useState } from "react";

import { ChallengeResponse,DomainDetail,VerifyResponse } from "./types";

export function getChallengeButtonLabel(
  isPending: boolean,
  hasChallenge: boolean,
): string {
  if (isPending) return "Getting your code...";
  return hasChallenge ? "Get a new confirmation code" : "Get your confirmation code";
}

const OWNERSHIP_WHY =
  "Before we can watch your domain or show your fake-email reports, we need to know it’s really yours. You prove it by adding one small, harmless note to your domain’s settings. It doesn’t change your website or your email.";

/** Guided steps for publishing the ownership record, with provider-specific help. */
export function OwnershipGuidedStep({
  domainId,
  domainName,
  challenge,
  verifyMsg,
  isVerifying,
  onVerifyNow,
  canEdit,
}: Readonly<{
  domainId: string;
  domainName: string;
  challenge: ChallengeResponse;
  verifyMsg: VerifyResponse | null;
  isVerifying: boolean;
  onVerifyNow: () => void;
  canEdit: boolean;
}>) {
  // null = use the provider we detected.
  const [override, setOverride] = useState<string | null>(null);
  const guidance = useQuery({
    queryKey: ["dns-guidance", domainId, override],
    queryFn: () =>
      apiRequest<DnsGuidance>(
        `/domains/${domainId}/verification/dns-guidance${
          override ? `?provider=${encodeURIComponent(override)}` : ""
        }`,
      ),
    staleTime: 5 * 60 * 1000,
  });

  return (
    <GuidedDnsStep
      domain={domainName}
      why={OWNERSHIP_WHY}
      records={[{ type: "TXT", host: challenge.txtName, value: challenge.txtValue }]}
      guidance={guidance.data}
      guidanceLoading={guidance.isLoading}
      guidanceError={guidance.isError}
      onProviderChange={setOverride}
      onCheck={onVerifyNow}
      isChecking={isVerifying}
      canCheck={canEdit}
      expiresAt={challenge.expiresAt}
      developerSubject={`Please add a DNS record to confirm ${domainName}`}
      result={
        verifyMsg
          ? { ok: verifyMsg.verified, message: verifyMsg.message }
          : null
      }
    />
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
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
          <h2 className="text-h3 font-semibold text-on-surface">
            Confirm you own this domain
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

      <VerificationStatusContent
        domainId={dom?.id ?? ""}
        domainName={dom?.name ?? ""}
        isVerified={Boolean(dom?.isVerified)}
        verifiedAt={dom?.verifiedAt ?? null}
        ver={ver}
        challenge={challenge}
        verifyMsg={verifyMsg}
        isVerifying={isVerifying}
        onVerifyNow={onVerifyNow}
        canEdit={canEdit}
      />
    </Card>
  );
}

export function VerificationStatusContent({
  domainId,
  domainName,
  isVerified,
  verifiedAt,
  ver,
  challenge,
  verifyMsg,
  isVerifying,
  onVerifyNow,
  canEdit,
}: Readonly<{
  domainId: string;
  domainName: string;
  isVerified: boolean;
  verifiedAt: string | null;
  ver: DomainVerificationStatusResponse | undefined;
  challenge: ChallengeResponse | null;
  verifyMsg: VerifyResponse | null;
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
            Domain confirmed
            {verifiedAt ? ` on ${new Date(verifiedAt).toLocaleString()}` : ""}.
            Monitoring and fake-email (DMARC) reports are now available.
          </span>
        </div>
        {ver && (
          <details className="text-caption text-on-surface-muted">
            <summary className="cursor-pointer">Show technical details</summary>
            <p className="mt-1">
              Status: {humanizeEnum(ver.verificationStatus)}
              {ver.lastCheckedAt
                ? ` · Last checked ${new Date(ver.lastCheckedAt).toLocaleString()}`
                : ""}
              {ver.failureCount > 0
                ? ` · Missed checks in a row: ${ver.failureCount}`
                : ""}
              {ver.graceUntil
                ? ` · Grace period until ${new Date(ver.graceUntil).toLocaleString()}`
                : ""}
            </p>
          </details>
        )}
      </div>
    );
  }

  return (
    <UnverifiedDomainContent
      domainId={domainId}
      domainName={domainName}
      ver={ver}
      challenge={challenge}
      verifyMsg={verifyMsg}
      isVerifying={isVerifying}
      onVerifyNow={onVerifyNow}
      canEdit={canEdit}
    />
  );
}

export function UnverifiedDomainContent({
  domainId,
  domainName,
  ver,
  challenge,
  verifyMsg,
  isVerifying,
  onVerifyNow,
  canEdit,
}: Readonly<{
  domainId: string;
  domainName: string;
  ver: DomainVerificationStatusResponse | undefined;
  challenge: ChallengeResponse | null;
  verifyMsg: VerifyResponse | null;
  isVerifying: boolean;
  onVerifyNow: () => void;
  canEdit: boolean;
}>) {
  const activeChallengeWithoutDetails = !challenge && ver?.hasActiveChallenge;
  return (
    <div className="mt-4 space-y-4">
      {!challenge && <p className="text-body-sm text-on-surface-subtle">{OWNERSHIP_WHY}</p>}
      {ver?.verificationStatus === "EXPIRED" && !challenge && (
        <p className="text-body-sm text-on-warn-container">
          Your last code expired. Get a new confirmation code to try again.
        </p>
      )}

      {challenge && (
        <OwnershipGuidedStep
          domainId={domainId}
          domainName={domainName}
          challenge={challenge}
          verifyMsg={verifyMsg}
          isVerifying={isVerifying}
          onVerifyNow={onVerifyNow}
          canEdit={canEdit}
        />
      )}

      {activeChallengeWithoutDetails && ver && (
        <div className="space-y-3 rounded-xl border border-outline-subtle bg-surface-subtle p-4">
          <p className="text-body-sm text-on-surface-subtle">
            {canEdit
              ? "You already have a confirmation code waiting. If you’ve added it to your domain settings, press Check now. To see the steps again, get a new confirmation code above."
              : "A confirmation code is already waiting. A team member who can edit this workspace can check it or get a new one."}
          </p>
          {canEdit && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span className="text-caption text-on-surface-muted">
                {ver.challengeExpiresAt
                  ? `Expires: ${new Date(ver.challengeExpiresAt).toLocaleString()}`
                  : ""}
              </span>
              <Button size="sm" onClick={onVerifyNow} disabled={isVerifying}>
                {isVerifying ? "Checking..." : "Check now"}
              </Button>
            </div>
          )}
          {verifyMsg && (
            <p
              role="status"
              className={`rounded-lg border p-3 text-body-sm ${
                verifyMsg.verified
                  ? "border-pass/30 bg-pass-container text-on-pass-container"
                  : "border-warn/30 bg-warn-container text-on-warn-container"
              }`}
            >
              {verifyMsg.message}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
