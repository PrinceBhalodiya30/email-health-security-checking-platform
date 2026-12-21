"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { SkeletonRows } from "@/components/ui/skeleton";
import { GuidedDnsStep } from "@/features/dns-guidance/guided-dns-step";
import type { DmarcLiveStatus, DmarcSetup } from "@/features/domains/detail/types";
import { dmarcPolicyLabel } from "@/features/notifications/alert-labels";
import {
  applyCloudflareFix,
  fetchCloudflareDomainState,
  planCloudflareFix,
  type CloudflarePlan,
} from "@/features/pro/api/pro.api";
import { ApiError, apiRequest } from "@/lib/api/client";

const WHY_BASE =
  "Anyone can send an email that looks like it came from your shop. Gmail and Outlook increasingly send those, and sometimes your real order emails, to spam. This turns on a safety setting that lets us see who is sending email as you. We start in watch-only mode, so none of your real emails will be blocked.";

function missMessage(status: DmarcLiveStatus): string {
  switch (status.state) {
    case "CHECK_FAILED":
      return "We couldn’t check your domain right now. Please try again in a minute.";
    case "PUBLISHED_NO_REPORTING_ADDRESS":
      return "We can see you already have this turned on, but it doesn’t send the daily summaries to us yet. Please use the updated value shown above.";
    default:
      return "We can’t see it yet.";
  }
}

function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleDateString() : "";
}

/**
 * The guided path to turn on DMARC ("fake-email protection"): why, who manages the domain,
 * one-click Cloudflare where it is safe, provider steps otherwise, a live check, and what
 * happens next. Raw records stay behind "Show technical details".
 */
export function DmarcSetupStepper({
  domainId,
  domainName,
  canEdit,
  isVerified,
}: Readonly<{
  domainId: string;
  domainName: string;
  canEdit: boolean;
  isVerified: boolean;
}>) {
  const queryClient = useQueryClient();
  const [override, setOverride] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);

  const status = useQuery({
    queryKey: ["dmarc-status", domainId],
    queryFn: () => apiRequest<DmarcLiveStatus>(`/domains/${domainId}/dmarc/status`),
  });
  const setup = useQuery({
    queryKey: ["dmarc-setup", domainId, override],
    queryFn: () =>
      apiRequest<DmarcSetup>(
        `/domains/${domainId}/dmarc/setup${override ? `?provider=${encodeURIComponent(override)}` : ""}`,
      ),
    enabled: status.data?.state !== "ACTIVE",
    staleTime: 60 * 1000,
  });
  const cloudflare = useQuery({
    queryKey: ["cloudflare-domain", domainId],
    queryFn: () => fetchCloudflareDomainState(domainId),
    enabled: canEdit && isVerified,
  });

  const st = status.data;

  if (status.isLoading) {
    return (
      <Card>
        <SkeletonRows rows={3} label="Checking your fake-email protection" />
      </Card>
    );
  }
  if (status.isError || !st) {
    return (
      <Card>
        <Alert
          variant="error"
          title="We couldn’t check your fake-email protection"
          action={
            <Button size="sm" variant="secondary" onClick={() => void status.refetch()}>
              Try again
            </Button>
          }
        >
          This is a loading problem. Please try again.
        </Alert>
      </Card>
    );
  }

  if (st.state === "ACTIVE") {
    return <ActiveSummary status={st} isFetching={status.isFetching} onRefresh={() => void status.refetch()} />;
  }

  const guidance = setup.data?.guidance;
  const forbidden = setup.error instanceof ApiError && setup.error.statusCode === 403;
  const policy = st.currentPolicy;
  // Only offer one click when it cannot change an existing blocking policy.
  const cfReady =
    canEdit &&
    isVerified &&
    cloudflare.data?.connected === true &&
    cloudflare.data.zone !== null &&
    (policy === null || policy === "none");
  const cfDetectedNotConnected =
    canEdit &&
    isVerified &&
    guidance?.detected === "cloudflare" &&
    cloudflare.data !== undefined &&
    !(cloudflare.data.connected && cloudflare.data.zone);

  const checkNow = async () => {
    setChecked(true);
    await status.refetch();
  };
  const result =
    checked && !status.isFetching ? { ok: false, message: missMessage(st) } : null;

  const record = setup.data?.newRecord;
  const canShowRecord = Boolean(record) && setup.data?.copyAllowed !== false;

  return (
    <Card>
      <div className="flex items-start gap-3">
        <ShieldAlert className="mt-1 h-5 w-5 shrink-0 text-warn" aria-hidden="true" />
        <div>
          <h2 className="text-h3 font-semibold text-on-surface">
            Stop scammers sending emails that look like they’re from {domainName}
          </h2>
          <p className="mt-1 text-body-sm text-on-surface-muted">
            {st.state === "PUBLISHED_NO_REPORTING_ADDRESS"
              ? "You already have this turned on, but we’re not receiving the daily summaries yet. One small change fixes that."
              : "This takes about 5 minutes. We’ll start in watch-only mode."}{" "}
            (Technical name: DMARC.)
          </p>
        </div>
      </div>

      <div className="mt-5 space-y-5">
        {st.state === "CHECK_FAILED" && (
          <Alert variant="warning">
            We couldn’t read your domain’s settings just now, so we can’t tell what’s set up yet.
            You can still follow the steps below.
          </Alert>
        )}
        {setup.data?.malformedRecord && (
          <Alert variant="info">
            Your domain already had a setting we couldn’t use as it was, so we’ve prepared a clean
            one.
          </Alert>
        )}
        {!st.reportingAddressExpected && (
          <p className="text-caption text-on-surface-muted">
            Reading the daily summaries automatically is part of Protect. Without it you can still
            turn this on and upload the summaries by hand below.
          </p>
        )}

        {cfReady && (
          <CloudflareOneClick
            domainId={domainId}
            zoneName={cloudflare.data?.zone?.zoneName ?? domainName}
            onApplied={async () => {
              await status.refetch();
              await queryClient.invalidateQueries({ queryKey: ["cloudflare-history", domainId] });
            }}
          />
        )}
        {cfDetectedNotConnected && (
          <p className="text-body-sm text-on-surface-subtle">
            Your domain looks like it’s on Cloudflare.{" "}
            <Link href="/dashboard/cloudflare" className="font-semibold text-primary hover:underline">
              Connect Cloudflare and we’ll add this for you
            </Link>
            , or follow the steps below.
          </p>
        )}

        {setup.isLoading && <SkeletonRows rows={3} label="Preparing your steps" />}
        {forbidden && (
          <p className="text-body-sm text-on-surface-subtle">
            Setting this up is available to workspace members who can edit domains. Ask an owner,
            admin or member to do it, or send them this page.
          </p>
        )}
        {setup.isError && !forbidden && (
          <Alert variant="error">
            We couldn’t prepare your steps. Please try again in a minute.
          </Alert>
        )}
        {setup.data && !canShowRecord && !forbidden && (
          <Alert variant="warning">
            We couldn’t safely prepare the change automatically. Please contact support or choose
            Done for You.
          </Alert>
        )}
        {setup.data && canShowRecord && record && (
          <GuidedDnsStep
            domain={domainName}
            why={WHY_BASE}
            records={[{ type: "TXT", host: setup.data.host, value: record }]}
            guidance={setup.data.guidance}
            guidanceLoading={false}
            onProviderChange={setOverride}
            onCheck={() => void checkNow()}
            isChecking={status.isFetching && checked}
            canCheck={canEdit}
            result={result}
            developerSubject={`Please turn on DMARC for ${domainName}`}
            doneForYouHref={
              isVerified ? `/dashboard/orders/new?domainId=${encodeURIComponent(domainId)}` : undefined
            }
          />
        )}
        {setup.data?.externalReportAuthorization?.required &&
          setup.data.externalReportAuthorization.verified !== true && (
            <details className="text-caption text-on-surface-muted">
              <summary className="cursor-pointer">Why might summaries be delayed?</summary>
              <p className="mt-1">
                Some mail providers only send summaries to an outside address once an extra
                permission note exists on our side. We add this for you. Until then the first
                summaries may take longer to arrive.
              </p>
            </details>
          )}
      </div>
    </Card>
  );
}

function ActiveSummary({
  status,
  isFetching,
  onRefresh,
}: Readonly<{ status: DmarcLiveStatus; isFetching: boolean; onRefresh: () => void }>) {
  const waiting = status.reportsProcessed === 0;
  return (
    <Card>
      <div className="flex items-start gap-3">
        <CheckCircle2 className="mt-1 h-5 w-5 shrink-0 text-pass" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2 className="text-h3 font-semibold text-on-surface">Fake-email protection is on</h2>
          <p className="mt-1 text-body-sm text-on-surface-subtle">
            Right now: {dmarcPolicyLabel(status.currentPolicy)}.
          </p>
          {!status.reportingAddressExpected ? (
            <p className="mt-2 text-body-sm text-on-surface-subtle">
              To have us read the daily summaries automatically you’ll need Protect. You can also
              upload them by hand below.
            </p>
          ) : waiting ? (
            <p className="mt-2 text-body-sm text-on-surface-subtle">
              Waiting for your first daily summaries. Gmail, Outlook and others usually send the
              first ones within 1 to 3 days. You don’t need to do anything.
            </p>
          ) : (
            <p className="mt-2 text-body-sm text-on-surface-subtle">
              {status.reportsProcessed} daily {status.reportsProcessed === 1 ? "summary" : "summaries"}{" "}
              received so far
              {status.lastReportReceivedAt ? `. The latest arrived on ${formatDate(status.lastReportReceivedAt)}` : ""}.
            </p>
          )}
          {status.currentPolicy === "none" && (
            <p className="mt-2 text-caption text-on-surface-muted">
              Once we’ve seen who sends email as you, we’ll tell you when it’s safe to start
              blocking fakes. You can follow that below.
            </p>
          )}
        </div>
        <Button size="sm" variant="secondary" onClick={onRefresh} disabled={isFetching}>
          {isFetching ? "Checking..." : "Check again"}
        </Button>
      </div>
    </Card>
  );
}

function CloudflareOneClick({
  domainId,
  zoneName,
  onApplied,
}: Readonly<{ domainId: string; zoneName: string; onApplied: () => Promise<void> }>) {
  const [plan, setPlan] = useState<CloudflarePlan | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [done, setDone] = useState(false);

  const preview = useMutation({
    mutationFn: () => planCloudflareFix(domainId, { action: "DMARC_SET_POLICY", policy: "none" }),
    onSuccess: (p) => {
      setPlan(p);
      setConfirmed(false);
      setDone(false);
    },
  });
  const apply = useMutation({
    mutationFn: () => applyCloudflareFix(domainId, { action: "DMARC_SET_POLICY", policy: "none" }),
    onSuccess: async () => {
      setPlan(null);
      setDone(true);
      await onApplied();
    },
  });

  const nothingToChange = plan?.changes.every((c) => c.op === "noop") ?? false;
  const errorText = (e: unknown) =>
    e instanceof Error ? e.message : "Something went wrong. Please try again.";

  return (
    <div className="rounded-xl border border-primary/30 bg-primary-container/30 p-4">
      <p className="text-body-sm font-semibold text-on-surface">Fastest way: let us add it through Cloudflare</p>
      <p className="mt-1 text-caption text-on-surface-muted">
        Your domain is connected to Cloudflare. We’ll show you the change first, and you can undo
        it any time.
      </p>
      {!plan && !done && (
        <Button className="mt-3" size="sm" onClick={() => preview.mutate()} disabled={preview.isPending}>
          {preview.isPending ? "Preparing..." : "Show me the change"}
        </Button>
      )}
      {preview.isError && (
        <p role="alert" className="mt-2 text-caption text-error">
          {errorText(preview.error)}
        </p>
      )}
      {plan && (
        <div className="mt-3 space-y-3">
          {plan.blocked ? (
            <Alert variant="warning">{plan.blocked}</Alert>
          ) : nothingToChange ? (
            <Alert variant="success">Nothing needs to change. This is already set up in Cloudflare.</Alert>
          ) : (
            <>
              <p className="text-body-sm text-on-surface">
                We’ll turn on watch-only fake-email protection for {zoneName} and ask mail providers
                to send their daily summaries to us. Your website and email won’t change.
              </p>
              <details className="text-caption text-on-surface-muted">
                <summary className="cursor-pointer">Show technical details</summary>
                <ul className="mt-2 space-y-2">
                  {plan.changes.map((c) => (
                    <li key={`${c.type}:${c.name}`} className="break-all font-mono">
                      {c.op.toUpperCase()} {c.type} {c.name}
                      {c.before ? <span className="block text-error">− {c.before}</span> : null}
                      {c.after ? <span className="block text-pass">+ {c.after}</span> : null}
                    </li>
                  ))}
                </ul>
              </details>
              <label className="flex items-start gap-2 text-body-sm text-on-surface">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                <span>I approve this change to my domain’s settings. I can undo it any time.</span>
              </label>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => apply.mutate()} disabled={!confirmed || apply.isPending}>
                  {apply.isPending ? "Applying..." : "Turn it on"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setPlan(null)} disabled={apply.isPending}>
                  Cancel
                </Button>
              </div>
            </>
          )}
          {apply.isError && (
            <p role="alert" className="text-caption text-error">
              {errorText(apply.error)}
            </p>
          )}
        </div>
      )}
      {done && (
        <Alert variant="success" className="mt-3">
          Saved. It can take up to a few hours to show up everywhere. We’ll check automatically, and
          you can press “Check again” any time.
        </Alert>
      )}
    </div>
  );
}

