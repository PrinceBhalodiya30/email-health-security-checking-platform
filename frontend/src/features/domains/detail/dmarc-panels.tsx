"use client";

import {
  dmarcPolicyLabel,
  dmarcReadinessCopy,
  humanizeEnum,
  reportImportStatusLabel,
} from "@/features/notifications/alert-labels";
import { DmarcSetupStepper } from "@/features/dmarc/dmarc-setup-stepper";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DmarcProtectNotice } from "@/features/billing/components/feature-gate-notices";
import { Card } from "@/components/ui/card";
import { SkeletonRows } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { DmarcAnalyticsCard } from "@/features/dmarc/dmarc-analytics";
import { apiRequest } from "@/lib/api/client";
import { useMutation,useQuery,useQueryClient } from "@tanstack/react-query";
import {
Check,
Copy
} from "lucide-react";
import { useState } from "react";

import { DmarcImport,DmarcReadiness,DmarcReportingAddress,DmarcSender } from "./types";

function ListError({
  title,
  onRetry,
  className,
}: Readonly<{ title: string; onRetry?: () => void; className: string }>) {
  return (
    <Alert
      variant="error"
      title={title}
      className={className}
      action={
        onRetry ? (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            Retry
          </Button>
        ) : undefined
      }
    >
      This is a loading problem, not an empty result. Please try again.
    </Alert>
  );
}

export function DmarcImportsList({
  isLoading,
  isError = false,
  onRetry,
  imports,
}: Readonly<{
  isLoading: boolean;
  isError?: boolean;
  onRetry?: () => void;
  imports: DmarcImport[];
}>) {
  if (isLoading) {
    return (
      <div className="mt-4"><SkeletonRows rows={2} label="Loading import status" /></div>
    );
  }
  if (isError) {
    return (
      <ListError title="Could not load imported reports" onRetry={onRetry} className="mt-4" />
    );
  }
  if (imports.length === 0) {
    return (
      <EmptyState
        title="No daily summaries have arrived yet."
        description="That’s normal for a new setup — once automatic reporting is turned on, mail providers usually send the first summary within 24–48 hours."
        className="mt-4 py-6"
      />
    );
  }
  return (
    <div className="mt-4 divide-y divide-outline-subtle">
      {imports.slice(0, 8).map((item) => (
        <div
          key={item.id}
          className="flex flex-wrap items-center justify-between gap-3 py-3"
        >
          <div className="min-w-0">
            <p className="truncate text-body-sm font-medium text-on-surface">
              {item.originalName}
            </p>
            <p className="text-caption text-on-surface-muted">
              {new Date(item.receivedAt).toLocaleString()}
            </p>
          </div>
          <span className="text-caption font-semibold text-on-surface">
            {reportImportStatusLabel(item.status)}
          </span>
        </div>
      ))}
    </div>
  );
}

export function DmarcReadinessBody({
  isLoading,
  isError,
  readiness,
}: Readonly<{
  isLoading: boolean;
  isError: boolean;
  readiness: DmarcReadiness | undefined;
}>) {
  if (isLoading) {
    return (
      <div className="mt-3">
        <SkeletonRows rows={2} label="Calculating readiness" />
      </div>
    );
  }
  if (isError) {
    return (
      <p className="mt-3 text-body-sm text-error">
        Could not calculate readiness.
      </p>
    );
  }
  if (!readiness) return null;
  return (
    <div className="mt-4 grid gap-4 md:grid-cols-[1fr_auto] md:items-center">
      <div>
        <p className="text-body-sm font-semibold text-on-surface">
          {dmarcReadinessCopy(readiness.status).title}
        </p>
        {dmarcReadinessCopy(readiness.status).detail && (
          <p className="mt-1 text-body-sm text-on-surface-subtle">
            {dmarcReadinessCopy(readiness.status).detail}
          </p>
        )}
        <p className="mt-1 text-caption text-on-surface-muted">
          {readiness.coverageDays} days of data · Right now:{" "}
          {dmarcPolicyLabel(readiness.currentPolicy)}
        </p>
        {readiness.requirements && (
          <ul className="mt-3 space-y-1 text-caption">
            {readiness.requirements.map((req) => (
              <li key={req.key} className="flex gap-2">
                <span aria-hidden className={req.met ? "text-pass" : "text-error"}>
                  {req.met ? "✓" : "✗"}
                </span>
                <span className="text-on-surface-subtle">
                  <span className="sr-only">
                    {req.met ? "Met: " : "Not met: "}
                  </span>
                  {req.label}
                  {req.detail ? ` — ${req.detail}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
        {readiness.fixSendersFirst > 0 && (
          <p className="mt-2 text-body-sm font-semibold text-error">
            Fix {readiness.fixSendersFirst} sender
            {readiness.fixSendersFirst === 1 ? "" : "s"} first
          </p>
        )}
        {readiness.actionableSenders && readiness.actionableSenders.length > 0 && (
          <ul className="mt-2 space-y-1 text-caption text-on-surface-subtle">
            {readiness.actionableSenders.map((item) => (
              <li key={item.id}>
                <span className="font-semibold text-on-surface">
                  {item.providerName}:
                </span>{" "}
                {item.reason}
                {item.recommendation && (
                  <span className="block text-on-surface-muted">
                    {item.recommendation}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {readiness.nextSteps && readiness.nextSteps.length > 0 && (
          <div className="mt-3 rounded-lg border border-outline-subtle bg-surface-subtle px-3 py-2 text-caption text-on-surface-subtle">
            <p className="font-semibold text-on-surface">
              {readiness.recommendedNextPolicy
                ? `Next step: ${dmarcPolicyLabel(readiness.recommendedNextPolicy)}`
                : "Next steps"}
            </p>
            <ul className="mt-1 list-disc pl-4">
              {readiness.nextSteps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-caption text-on-surface-muted">
        <span>Senders found</span>
        <strong className="text-right text-on-surface">
          {readiness.identifiedSenders}
        </strong>
        <span>Passing</span>
        <strong className="text-right text-on-surface">
          {readiness.passingSenders}
        </strong>
        <span>Failing</span>
        <strong className="text-right text-error">
          {readiness.failingSenders}
        </strong>
        <span>Not sure yet</span>
        <strong className="text-right text-on-surface">
          {readiness.unknownSenders}
        </strong>
      </div>
    </div>
  );
}

export function formatSenderStatusLabel(status: DmarcSender["status"]): string {
  if (status === "BLOCKED") return "Blocked (not mine)";
  if (status === "APPROVED") return "Approved (mine)";
  return humanizeEnum(status);
}

export function DmarcSendersList({
  isLoading,
  isError = false,
  onRetry,
  senders,
  canEdit,
  isPending,
  onDecision,
  onBulkDecision,
}: Readonly<{
  isLoading: boolean;
  isError?: boolean;
  onRetry?: () => void;
  senders: DmarcSender[];
  canEdit: boolean;
  isPending: boolean;
  onDecision: (senderId: string, status: DmarcSender["status"]) => void;
  /** Bulk classification. Deliberately excludes BLOCKED: blocking is a per-sender judgement. */
  onBulkDecision?: (senderIds: string[], status: Exclude<DmarcSender["status"], "BLOCKED">) => void;
}>) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const selectedIds = senders.filter((s) => selected.has(s.id)).map((s) => s.id);
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const bulk = (status: Exclude<DmarcSender["status"], "BLOCKED">) => {
    onBulkDecision?.(selectedIds, status);
    setSelected(new Set());
  };
  if (isLoading) {
    return (
      <div className="mt-3"><SkeletonRows rows={2} label="Loading senders" /></div>
    );
  }
  if (isError) {
    return <ListError title="Could not load senders" onRetry={onRetry} className="mt-3" />;
  }
  if (senders.length === 0) {
    return (
      <EmptyState title="We haven’t identified any senders yet. They’ll appear once your first daily summaries arrive." className="mt-3 py-6" />
    );
  }
  return (
    <div className="mt-4 divide-y divide-outline-subtle">
      {canEdit && onBulkDecision && (
        <div className="flex flex-wrap items-center gap-2 pb-4" data-testid="dmarc-bulk-bar">
          <label className="flex items-center gap-2 text-body-sm text-on-surface">
            <input
              type="checkbox"
              checked={selectedIds.length === senders.length}
              onChange={(e) =>
                setSelected(e.target.checked ? new Set(senders.map((s) => s.id)) : new Set())
              }
            />
            Select all
          </label>
          <span className="text-caption text-on-surface-muted" aria-live="polite">
            {selectedIds.length} selected
          </span>
          <Button size="sm" variant="secondary" disabled={isPending || selectedIds.length === 0} onClick={() => bulk("APPROVED")}>
            Mark selected as mine
          </Button>
          <Button size="sm" variant="secondary" disabled={isPending || selectedIds.length === 0} onClick={() => bulk("IGNORED")}>
            Ignore selected
          </Button>
          <Button size="sm" variant="ghost" disabled={isPending || selectedIds.length === 0} onClick={() => bulk("UNREVIEWED")}>
            Reset selected
          </Button>
        </div>
      )}
      {senders.map((sender) => (
        <div key={sender.id} className="py-4 first:pt-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              {canEdit && onBulkDecision && (
                <input
                  type="checkbox"
                  className="mt-1.5"
                  aria-label={`Select sender ${sender.providerName}`}
                  checked={selected.has(sender.id)}
                  onChange={() => toggle(sender.id)}
                />
              )}
              <div>
              <p className="text-body font-semibold text-on-surface">
                {sender.providerName}
              </p>
              <p className="mt-1 text-caption text-on-surface-muted">
                {sender.sourceIps.join(", ")}
              </p>
              </div>
            </div>
            <span
              className={`text-caption font-semibold ${sender.status === "BLOCKED" ? "text-error" : "text-on-surface"}`}
            >
              {formatSenderStatusLabel(sender.status)}
            </span>
          </div>
          {sender.reverseDns.length > 0 && (
            <p className="mt-1 break-all text-caption text-on-surface-muted">
              Reverse DNS: {sender.reverseDns.join(", ")}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2 text-caption text-on-surface-muted">
            <span>{sender.messageCount} messages</span>
            <span>{sender.passingMessages} passing</span>
            <span>{sender.failingMessages} failing</span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-caption text-on-surface-muted">
            <span>
              SPF: {sender.spfPassCount} pass · {sender.spfAlignedCount} aligned
            </span>
            <span>
              DKIM: {sender.dkimPassCount} pass · {sender.dkimAlignedCount} aligned
            </span>
            <span>
              Receiver: {sender.receiverDecisions.NONE} delivered ·{" "}
              {sender.receiverDecisions.QUARANTINE} quarantined ·{" "}
              {sender.receiverDecisions.REJECT} rejected
            </span>
          </div>
          <p className="mt-2 text-caption text-on-surface-subtle">
            {sender.recommendation}
          </p>
          {canEdit && (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={isPending || sender.status === "APPROVED"}
                onClick={() => onDecision(sender.id, "APPROVED")}
              >
                This is mine
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={isPending || sender.status === "BLOCKED"}
                onClick={() => onDecision(sender.id, "BLOCKED")}
              >
                Not mine (spoofing)
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={isPending || sender.status === "IGNORED"}
                onClick={() => onDecision(sender.id, "IGNORED")}
              >
                Ignore
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={isPending || sender.status === "UNREVIEWED"}
                onClick={() => onDecision(sender.id, "UNREVIEWED")}
              >
                Reset
              </Button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function DmarcReportsPanel({
  domainId,
  domainName,
  isVerified,
  canEdit,
}: Readonly<{ domainId: string; domainName: string; isVerified: boolean; canEdit: boolean }>) {
  const queryClient = useQueryClient();
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const addressQuery = useQuery({
    queryKey: ["dmarc-address", domainId],
    queryFn: () =>
      apiRequest<DmarcReportingAddress>(
        `/domains/${domainId}/dmarc/reporting-address`,
      ),
  });
  const importsQuery = useQuery({
    queryKey: ["dmarc-imports", domainId],
    queryFn: () =>
      apiRequest<DmarcImport[]>(`/domains/${domainId}/dmarc/imports`),
    refetchInterval: (query) =>
      query.state.data?.some((item) =>
        ["RECEIVED", "QUEUED", "PROCESSING"].includes(item.status),
      )
        ? 3000
        : false,
  });
  const sendersQuery = useQuery({
    queryKey: ["dmarc-senders", domainId],
    queryFn: () =>
      apiRequest<DmarcSender[]>(`/domains/${domainId}/dmarc/senders`),
  });
  const readinessQuery = useQuery({
    queryKey: ["dmarc-readiness", domainId],
    queryFn: () =>
      apiRequest<DmarcReadiness>(`/domains/${domainId}/dmarc/readiness`),
  });
  const uploadMutation = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.set("file", file);
      return apiRequest<{ importId: string; status: string; duplicate: boolean }>(
        `/domains/${domainId}/dmarc/reports/upload`,
        { method: "POST", body: form },
      );
    },
    onSuccess: () => {
      setUploadError(null);
      void queryClient.invalidateQueries({ queryKey: ["dmarc-imports", domainId] });
      void queryClient.invalidateQueries({ queryKey: ["dmarc-senders", domainId] });
      void queryClient.invalidateQueries({ queryKey: ["dmarc-readiness", domainId] }); void queryClient.invalidateQueries({ queryKey: ["dmarc-analytics", domainId] });
    },
    onError: (error) =>
      setUploadError(error instanceof Error ? error.message : "Upload failed."),
  });

  const bulkDecisionMutation = useMutation({
    mutationFn: async ({
      senderIds,
      status,
    }: {
      senderIds: string[];
      status: DmarcSender["status"];
    }) => {
      const results = await Promise.allSettled(
        senderIds.map((senderId) =>
          apiRequest(`/domains/${domainId}/dmarc/senders/${senderId}/status`, {
            method: "PATCH",
            body: { status },
          }),
        ),
      );
      const failed = results.filter((r) => r.status === "rejected").length;
      if (failed > 0) {
        throw new Error(`${failed} of ${senderIds.length} sender updates failed.`);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["dmarc-senders", domainId] });
      void queryClient.invalidateQueries({ queryKey: ["dmarc-readiness", domainId] });
      void queryClient.invalidateQueries({ queryKey: ["dmarc-analytics", domainId] });
    },
    onSuccess: () => setDecisionError(null),
    onError: (error) =>
      setDecisionError(error instanceof Error ? error.message : "Bulk update failed."),
  });

  const decisionMutation = useMutation({
    mutationFn: ({
      senderId,
      status,
    }: {
      senderId: string;
      status: DmarcSender["status"];
    }) =>
      apiRequest<{ senderId: string; status: string }>(
        `/domains/${domainId}/dmarc/senders/${senderId}/status`,
        { method: "PATCH", body: { status } },
      ),
    onSuccess: () => {
      setDecisionError(null);
      void queryClient.invalidateQueries({ queryKey: ["dmarc-senders", domainId] });
      void queryClient.invalidateQueries({ queryKey: ["dmarc-readiness", domainId] }); void queryClient.invalidateQueries({ queryKey: ["dmarc-analytics", domainId] });
    },
    onError: (error) => {
      setDecisionError(
        error instanceof Error ? error.message : "Unable to update sender decision.",
      );
    },
  });

  const copyValue = async (key: string, value: string) => {
    setCopyError(null);
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.setTimeout(() => setCopied(null), 1500);
    } catch {
      setCopyError("Unable to copy to clipboard. Copy the value manually.");
    }
  };

  const imports = importsQuery.data ?? [];
  const senders = sendersQuery.data ?? [];
  const readiness = readinessQuery.data;

  return (
    <div className="space-y-6">
      <DmarcSetupStepper
        domainId={domainId}
        domainName={domainName}
        canEdit={canEdit}
        isVerified={isVerified}
      />
      <DmarcProtectNotice />
      {addressQuery.isLoading && (
        <Card><SkeletonRows rows={2} label="Loading reporting address" /></Card>
      )}
      {addressQuery.isError && (
        <Card><p className="text-body-sm text-error">Could not load the reporting address.</p></Card>
      )}
      {addressQuery.data && (
        <Card>
          <h2 className="text-h3 font-semibold text-on-surface">
            Where we receive your daily summaries
          </h2>
          {addressQuery.data.reportingAddress ? (
            <>
              <p className="mt-2 text-body-sm text-on-surface-subtle">
                Add this address to your domain’s DMARC setting so Gmail, Outlook
                and others send daily summaries to us automatically — you don’t
                need to upload any files yourself.
              </p>
              <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-outline bg-surface-subtle px-3 py-3">
                <code className="break-all font-mono text-body-sm text-on-surface">
                  {addressQuery.data.reportingAddress}
                </code>
                <button
                  type="button"
                  onClick={() =>
                    void copyValue("address", addressQuery.data!.reportingAddress!)
                  }
                  className="shrink-0 text-on-surface-muted hover:text-on-surface"
                  aria-label="Copy reporting address"
                >
                  {copied === "address" ? (
                    <Check className="h-4 w-4 text-pass" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                </button>
              </div>
              {copyError && (
                <p role="alert" className="mt-2 text-caption text-error">
                  {copyError}
                </p>
              )}
              {addressQuery.data.instructions && (
                <details className="mt-3">
                  <summary className="cursor-pointer text-caption font-medium text-on-surface-muted hover:text-on-surface">
                    Show technical setup details
                  </summary>
                  <p className="mt-2 text-body-sm text-on-surface-subtle">
                    {addressQuery.data.instructions}
                  </p>
                </details>
              )}
            </>
          ) : (
            <p className="mt-3 rounded-lg border border-outline-subtle bg-surface-subtle px-3 py-2 text-body-sm text-on-surface-subtle">
              Automatic receiving isn’t switched on for this workspace yet. You
              can still upload summaries you already receive in your inbox below.
            </p>
          )}
        </Card>
      )}

      <Card>
        <h2 className="text-h3 font-semibold text-on-surface">
          Upload daily summaries by hand{" "}
          <span className="text-body-sm font-normal text-on-surface-muted">
            (optional)
          </span>
        </h2>
        <p className="mt-2 text-body-sm text-on-surface-subtle">
          You don’t need to find or create a file. When automatic reporting is
          turned on above, Gmail, Outlook and others send summaries directly to
          us within 24–48 hours. Only use this section if you already receive
          DMARC summary emails in your own inbox.
        </p>
        {canEdit ? (
          <label className="mt-4 flex min-h-14 cursor-pointer flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-outline px-4 py-3 hover:border-primary">
            <span className="text-body-sm font-medium text-on-surface">
              Choose a summary file
            </span>
            <span className="text-caption text-on-surface-muted">
              .xml, .zip, .gz, or .eml (max 10 MB)
            </span>
            <input
              type="file"
              accept=".xml,.gz,.zip,.eml,application/xml,application/gzip,application/zip,message/rfc822"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) uploadMutation.mutate(file);
                event.target.value = "";
              }}
            />
          </label>
        ) : (
          <p className="mt-4 text-caption text-on-surface-muted">
            Workspace viewers can see the summaries but can’t upload them or change
            sender decisions.
          </p>
        )}
        {uploadMutation.isPending && <p className="mt-3 text-body-sm text-on-surface-muted">Uploading...</p>}
        {uploadError && <p role="alert" className="mt-3 text-body-sm text-error">{uploadError}</p>}
        <DmarcImportsList
          isLoading={importsQuery.isLoading}
          isError={importsQuery.isError}
          onRetry={() => void importsQuery.refetch()}
          imports={imports}
        />
      </Card>

      <Card>
        <h2 className="text-h3 font-semibold text-on-surface">Ready to block fake emails?</h2>
        <DmarcReadinessBody
          isLoading={readinessQuery.isLoading}
          isError={readinessQuery.isError}
          readiness={readiness}
        />
      </Card>

      <DmarcAnalyticsCard domainId={domainId} />

      <Card>
        <h2 className="text-h3 font-semibold text-on-surface">Who sends email as you</h2>
        {decisionError && (
          <p role="alert" className="mt-2 text-caption text-error">{decisionError}</p>
        )}
        <DmarcSendersList
          isLoading={sendersQuery.isLoading}
          isError={sendersQuery.isError}
          onRetry={() => void sendersQuery.refetch()}
          senders={senders}
          canEdit={canEdit}
          isPending={decisionMutation.isPending || bulkDecisionMutation.isPending}
          onDecision={(senderId, status) =>
            decisionMutation.mutate({ senderId, status })
          }
          onBulkDecision={(senderIds, status) =>
            bulkDecisionMutation.mutate({ senderIds, status })
          }
        />
      </Card>
    </div>
  );
}

