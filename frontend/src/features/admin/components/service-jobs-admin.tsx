"use client";

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input, Select, Textarea } from "@/components/ui/field";
import { Pagination } from "@/components/ui/pagination";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";
import { SkeletonRows } from "@/components/ui/skeleton";
import { StatusPill } from "@/features/billing/components/status-pill";
import { formatDate } from "@/features/billing/billing-state";
import { DnsFixProposalCard } from "@/features/admin/components/dns-fix-proposal-card";
import {
  adminEnsureDnsFixForJob,
  adminFetchDnsFixes,
} from "@/features/pro/api/pro.api";
import { apiRequest } from "@/lib/api/client";

export const JOB_STATUSES = [
  "QUEUED",
  "AWAITING_ACCESS",
  "IN_PROGRESS",
  "AWAITING_CUSTOMER",
  "DONE",
  "CANCELED",
] as const;
type JobStatus = (typeof JOB_STATUSES)[number];
const PAGE_SIZE = 25;

const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  QUEUED: "Queued",
  AWAITING_ACCESS: "Awaiting access",
  IN_PROGRESS: "In progress",
  AWAITING_CUSTOMER: "Awaiting customer",
  DONE: "Done",
  CANCELED: "Canceled",
};
const statusLabel = (s: JobStatus) => JOB_STATUS_LABEL[s];

/** Mirrors backend domain/order-status.ts; the backend enforces it, this only hides impossible choices. */
const NEXT: Record<JobStatus, JobStatus[]> = {
  QUEUED: ["AWAITING_ACCESS", "IN_PROGRESS", "CANCELED"],
  AWAITING_ACCESS: ["IN_PROGRESS", "AWAITING_CUSTOMER", "CANCELED"],
  IN_PROGRESS: ["AWAITING_CUSTOMER", "AWAITING_ACCESS", "DONE", "CANCELED"],
  AWAITING_CUSTOMER: ["IN_PROGRESS", "CANCELED"],
  DONE: [],
  CANCELED: [],
};
export const allowedNextStatuses = (s: JobStatus): JobStatus[] => [
  s,
  ...NEXT[s],
];

interface JobListItem {
  id: string;
  status: JobStatus;
  orderStatus: string;
  domainName: string | null;
  customerEmail: string;
  paidAt: string | null;
}
interface JobDetail extends JobListItem {
  orderId: string;
  assignedToUserId: string | null;
  /** What the customer wrote. Read-only for staff. */
  customerNotes: string | null;
  /** What staff write for the customer. */
  teamNotes: string | null;
  internalNotes: string | null;
  dnsHost: string | null;
  beforeScanId: string | null;
  afterScanId: string | null;
  fixPlanId: string | null;
  agreedFixes: string[];
  agreedFixesApproval: { approvedAt: string; approvedByUserId: string } | null;
  platforms: string[];
  otherPlatformName: string | null;
  platformEvidence: { platform: string; note: string }[];
  dnsActivity: {
    proposals: {
      id: string;
      status: string;
      action: string | null;
      service: string | null;
      createdAt: string;
      appliedAt: string | null;
    }[];
    changes: {
      id: string;
      status: string;
      action: string;
      service: string | null;
      recordCount: number;
      createdAt: string;
      verifiedAt: string | null;
      revertedAt: string | null;
    }[];
  };
  authorisation: {
    acceptedAt: string;
    version: string;
    userId: string;
    ip: string | null;
  } | null;
  followUp: {
    status: string;
    dueAt: string;
    completedAt: string | null;
    afterScore: number | null;
    followUpScore: number | null;
    regressed: boolean;
  } | null;
  completedAt: string | null;
}

const JOB_TONE: Record<JobStatus, "success" | "neutral" | "warning" | "info"> = {
  DONE: "success",
  CANCELED: "neutral",
  QUEUED: "warning",
  AWAITING_ACCESS: "info",
  IN_PROGRESS: "info",
  AWAITING_CUSTOMER: "info",
};
const tone = (s: JobStatus) => JOB_TONE[s];

export function ServiceJobsAdmin() {
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [pendingSelect, setPendingSelect] = useState<string | null>(null);
  useEffect(() => {
    const jobId = new URLSearchParams(window.location.search).get("jobId")?.trim();
    if (jobId) setSelected(jobId);
  }, []);
  const choose = (id: string) => {
    if (id === selected) return;
    if (dirty) setPendingSelect(id);
    else setSelected(id);
  };
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search.trim());
  const editorRef = useRef<HTMLDivElement>(null);
  const list = useQuery({
    queryKey: ["admin", "service-jobs", status, page, debouncedSearch],
    queryFn: () => {
      const qs = new URLSearchParams({
        limit: String(PAGE_SIZE),
        page: String(page),
      });
      if (status) qs.set("status", status);
      const trimmedSearch = debouncedSearch.slice(0, 120);
      if (trimmedSearch) qs.set("search", trimmedSearch);
      return apiRequest<{ items: JobListItem[]; total: number }>(
        `/admin/service-jobs?${qs.toString()}`,
      );
    },
    placeholderData: keepPreviousData,
  });
  const visible = list.data?.items ?? [];
  useEffect(() => {
    if (selected && window.matchMedia?.("(max-width: 1023px)").matches) {
      editorRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
  }, [selected]);
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <Card padding="none">
        <div className="flex items-center justify-between gap-3 p-4">
          <h2 className="text-h3 font-semibold text-on-surface">
            Paid Done for You jobs
          </h2>
          <Select
            aria-label="Filter by status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            className="w-44"
          >
            <option value="">All statuses</option>
            {JOB_STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </Select>
        </div>
        <div className="px-4 pb-3">
          <Input
            type="search"
            aria-label="Search domain or customer email"
            placeholder="Search domain or customer email"
            maxLength={120}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>
        {(() => {
          if (list.isLoading) {
            return (
              <div className="p-4">
                <SkeletonRows rows={4} label="Loading jobs" />
              </div>
            );
          }
          if (list.isError) {
            return (
              <div className="p-4">
                <Alert
                  variant="error"
                  action={
                    <Button size="sm" variant="secondary" onClick={() => void list.refetch()}>
                      Retry
                    </Button>
                  }
                >
                  Jobs could not be loaded.
                </Alert>
              </div>
            );
          }
          if (visible.length === 0) {
            return (
              <p className="p-4 text-body-sm text-on-surface-muted">
                No paid jobs match.
              </p>
            );
          }
          return (
            <ul className="divide-y divide-outline-subtle">
              {visible.map((j) => (
                <li key={j.id}>
                  <button
                    type="button"
                    onClick={() => choose(j.id)}
                    aria-current={selected === j.id ? "true" : undefined}
                    className={`flex w-full flex-wrap items-center justify-between gap-2 p-4 text-left hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${selected === j.id ? "bg-primary-container/40 shadow-[inset_3px_0_0_0_var(--color-primary,currentColor)]" : ""}`}
                  >
                    <span>
                      <span className="block break-all font-mono text-body-sm font-semibold">
                        {j.domainName}
                      </span>
                      <span className="block text-caption text-on-surface-muted">
                        {j.customerEmail} · paid {formatDate(j.paidAt)}
                      </span>
                    </span>
                    <StatusPill tone={tone(j.status)}>
                      {statusLabel(j.status)}
                    </StatusPill>
                  </button>
                </li>
              ))}
            </ul>
          );
        })()}
        <Pagination
          page={page}
          limit={PAGE_SIZE}
          total={list.data?.total ?? 0}
          onPageChange={setPage}
          isLoading={list.isFetching}
        />
      </Card>
      <div ref={editorRef} className="scroll-mt-4">
        {selected ? (
          <JobEditor key={selected} jobId={selected} onDirtyChange={setDirty} />
        ) : (
          !(list.data && visible.length === 0) && (
            <Card>
              <p className="text-body-sm text-on-surface-muted">
                Select a job to manage it.
              </p>
            </Card>
          )
        )}
      </div>
      <ConfirmDialog
        open={pendingSelect !== null}
        title="Discard unsaved changes?"
        description="You have unsaved edits on this job. Opening another job will discard them."
        confirmLabel="Discard and switch"
        onCancel={() => setPendingSelect(null)}
        onConfirm={() => {
          setSelected(pendingSelect);
          setDirty(false);
          setPendingSelect(null);
        }}
      />
    </div>
  );
}

function JobEditor({
  jobId,
  onDirtyChange,
}: Readonly<{ jobId: string; onDirtyChange: (dirty: boolean) => void }>) {
  const qc = useQueryClient();
  const job = useQuery({
    queryKey: ["admin", "service-job", jobId],
    queryFn: () => apiRequest<JobDetail>(`/admin/service-jobs/${jobId}`),
  });
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [confirmTerminal, setConfirmTerminal] = useState(false);
  useEffect(() => {
    onDirtyChange(form !== null);
    return () => onDirtyChange(false);
  }, [form, onDirtyChange]);
  const [msg, setMsg] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiRequest<JobDetail>(`/admin/service-jobs/${jobId}`, {
        method: "PATCH",
        body,
      }),
    onSuccess: () => {
      setMsg({ kind: "success", text: "Saved." });
      setForm(null);
      void qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) =>
      setMsg({
        kind: "error",
        text: e instanceof Error ? e.message : "Could not save.",
      }),
  });

  const reopen = useMutation({
    mutationFn: (reason: string) =>
      apiRequest<JobDetail>(`/admin/service-jobs/${jobId}/reopen`, {
        method: "POST",
        body: { reason },
      }),
    onSuccess: () => {
      setMsg({ kind: "success", text: "Job re-opened." });
      setForm(null);
      void qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) =>
      setMsg({
        kind: "error",
        text: e instanceof Error ? e.message : "Could not re-open.",
      }),
  });

  if (job.isLoading)
    return (
      <Card>
        <SkeletonRows rows={5} label="Loading job" />
      </Card>
    );
  if (job.isError || !job.data)
    return (
      <Alert
        variant="error"
        action={
          <Button size="sm" variant="secondary" onClick={() => void job.refetch()}>
            Retry
          </Button>
        }
      >
        The job could not be loaded.
      </Alert>
    );
  const j = job.data;
  const closed = j.status === "DONE" || j.status === "CANCELED";
  const v = form ?? {
    status: j.status,
    assignedToUserId: j.assignedToUserId ?? "",
    teamNotes: j.teamNotes ?? "",
    waiver: "",
    reopenReason: "",
    internalNotes: j.internalNotes ?? "",
    beforeScanId: j.beforeScanId ?? "",
    afterScanId: j.afterScanId ?? "",
    fixPlanId: j.fixPlanId ?? "",
    agreedFixes: j.agreedFixes.join("\n"),
    ...Object.fromEntries(
      j.platforms.map((p) => [
        `note:${p}`,
        j.platformEvidence.find((e) => e.platform === p)?.note ?? "",
      ]),
    ),
  };
  const set = (k: string, val: string) => setForm({ ...v, [k]: val });
  const requestSubmit = () => {
    if ((v.status === "DONE" || v.status === "CANCELED") && v.status !== j.status) {
      setConfirmTerminal(true);
    } else {
      submit();
    }
  };
  const submit = () => {
    setMsg(null);
    const nul = (s: string) => (s.trim() === "" ? null : s.trim());
    save.mutate({
      status: v.status,
      assignedToUserId: nul(v.assignedToUserId),
      teamNotes: nul(v.teamNotes),
      ...(v.status === "DONE" && v.waiver.trim()
        ? { platformEvidenceWaiver: v.waiver.trim() }
        : {}),
      internalNotes: nul(v.internalNotes),
      beforeScanId: nul(v.beforeScanId),
      afterScanId: nul(v.afterScanId),
      fixPlanId: nul(v.fixPlanId),
      agreedFixes: v.agreedFixes
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
      platformEvidence: j.platforms
        .map((p) => ({ platform: p, note: (v[`note:${p}`] ?? "").trim() }))
        .filter((e) => e.note !== ""),
    });
  };
  return (
    <Card>
      <h2 className="break-all font-mono text-h3 font-semibold text-on-surface">
        {j.domainName}
      </h2>
      <p className="text-caption text-on-surface-muted">
        {j.customerEmail} ·{" "}
        <Link
          href={`/admin/billing?tab=orders&search=${encodeURIComponent(j.domainName ?? j.customerEmail)}`}
          className="text-primary underline-offset-2 hover:underline"
        >
          order status {j.orderStatus}
        </Link>
      </p>
      {j.dnsHost && (
        <p className="mt-1 text-body-sm">Customer DNS host: {j.dnsHost}</p>
      )}
      {closed && (
        <Alert variant="info" className="mt-3">
          This job is closed and can no longer be changed.
        </Alert>
      )}
      {j.status === "DONE" && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field label="Re-open reason (audited)" id="sj-reopen">
            <Input
              id="sj-reopen"
              maxLength={500}
              value={v.reopenReason}
              onChange={(e) => set("reopenReason", e.target.value)}
            />
          </Field>
          <Button
            type="button"
            variant="secondary"
            loading={reopen.isPending}
            disabled={v.reopenReason.trim().length < 10}
            onClick={() => reopen.mutate(v.reopenReason.trim())}
          >
            Re-open job
          </Button>
        </div>
      )}
      {msg && (
        <Alert variant={msg.kind} className="mt-3">
          {msg.text}
        </Alert>
      )}
      <form
        className="mt-4 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          requestSubmit();
        }}
      >
        <div className="rounded-lg bg-surface-subtle p-3 text-body-sm text-on-surface-subtle">
          <p>
            <span className="font-semibold">Platforms in scope:</span>{" "}
            {j.platforms.length > 0
              ? j.platforms
                  .map((p) =>
                    p === "OTHER" && j.otherPlatformName
                      ? `OTHER (${j.otherPlatformName})`
                      : p,
                  )
                  .join(", ")
              : "not recorded"}
          </p>
          <p>
            <span className="font-semibold">DNS authorisation:</span>{" "}
            {j.authorisation
              ? `accepted ${new Date(j.authorisation.acceptedAt).toLocaleString()} (wording ${j.authorisation.version})`
              : "not recorded (order pre-dates authorisation capture)"}
          </p>
        </div>
        <div className="text-body-sm text-on-surface-subtle">
          <p className="font-semibold">DNS work linked to this job</p>
          {j.dnsActivity.proposals.length === 0 &&
          j.dnsActivity.changes.length === 0 ? (
            <p>
              None. DNS help requests and Cloudflare changes made while this job
              is open appear here.
            </p>
          ) : (
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {j.dnsActivity.proposals.map((p) => (
                <li key={p.id}>
                  Help request {p.status}
                  {p.action ? ` · ${p.action}` : ""}
                  {p.service ? ` · ${p.service}` : ""} ·{" "}
                  {new Date(p.createdAt).toLocaleDateString()}
                </li>
              ))}
              {j.dnsActivity.changes.map((c) => (
                <li key={c.id}>
                  Cloudflare change {c.status} · {c.action}
                  {c.service ? ` · ${c.service}` : ""} · {c.recordCount} record
                  {c.recordCount === 1 ? "" : "s"} ·{" "}
                  {new Date(c.createdAt).toLocaleDateString()}
                  {c.revertedAt ? " · rolled back" : ""}
                </li>
              ))}
            </ul>
          )}
        </div>
        {j.followUp && (() => {
          const followUpRegressNote = j.followUp.regressed
            ? ", REGRESSED: review it"
            : "";
          const followUpText =
            j.followUp.status === "COMPLETE"
              ? ` (${j.followUp.followUpScore ?? "no score"} vs ${j.followUp.afterScore ?? "no score"} at handover${followUpRegressNote})`
              : ` (due ${new Date(j.followUp.dueAt).toLocaleDateString()})`;
          return (
            <p className="text-body-sm text-on-surface-subtle">
              <span className="font-semibold">Follow-up scan:</span>{" "}
              {j.followUp.status}
              {followUpText}
            </p>
          );
        })()}
        <Field label="Status" id="sj-status">
          <Select
            id="sj-status"
            value={v.status}
            disabled={closed}
            onChange={(e) => set("status", e.target.value)}
          >
            {allowedNextStatuses(j.status).map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Assigned admin user ID (optional)" id="sj-assigned">
          <Input
            id="sj-assigned"
            placeholder="UUID of admin user (leave blank to unassign)"
            disabled={closed}
            value={v.assignedToUserId}
            onChange={(e) => set("assignedToUserId", e.target.value)}
          />
        </Field>
        <Field label="Agreed fixes (one per line)" id="sj-fixes">
          <Textarea
            id="sj-fixes"
            rows={3}
            disabled={closed}
            value={v.agreedFixes}
            onChange={(e) => set("agreedFixes", e.target.value)}
          />
        </Field>
        {j.platforms.map((p) => {
          const labelName =
            p === "OTHER" && j.otherPlatformName
              ? `${p} (${j.otherPlatformName})`
              : p;
          return (
            <Field
              key={p}
              label={`Evidence for ${labelName} (what you confirmed there; shown in the handover report)`}
              id={`sj-evidence-${p}`}
            >
              <Textarea
                id={`sj-evidence-${p}`}
                rows={2}
                maxLength={500}
                disabled={closed}
                value={v[`note:${p}`] ?? ""}
                onChange={(e) => set(`note:${p}`, e.target.value)}
              />
            </Field>
          );
        })}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Before scan ID" id="sj-before">
            <Input
              id="sj-before"
              disabled={closed}
              value={v.beforeScanId}
              onChange={(e) => set("beforeScanId", e.target.value)}
            />
            {v.beforeScanId.trim() && (
              <Link
                href={`/dashboard/scans/${encodeURIComponent(v.beforeScanId.trim())}`}
                className="mt-1 inline-block text-caption text-primary underline-offset-2 hover:underline"
              >
                View scan
              </Link>
            )}
          </Field>
          <Field label="After scan ID" id="sj-after">
            <Input
              id="sj-after"
              disabled={closed}
              value={v.afterScanId}
              onChange={(e) => set("afterScanId", e.target.value)}
            />
            {v.afterScanId.trim() && (
              <Link
                href={`/dashboard/scans/${encodeURIComponent(v.afterScanId.trim())}`}
                className="mt-1 inline-block text-caption text-primary underline-offset-2 hover:underline"
              >
                View scan
              </Link>
            )}
          </Field>
          <Field label="Fix plan ID" id="sj-plan">
            <Input
              id="sj-plan"
              disabled={closed}
              value={v.fixPlanId}
              onChange={(e) => set("fixPlanId", e.target.value)}
            />
          </Field>
        </div>
        {j.customerNotes && (
          <div className="rounded border border-outline-subtle p-3 text-body-sm">
            <p className="text-caption font-semibold text-on-surface-subtle">
              Customer&apos;s own notes (read-only)
            </p>
            <p className="mt-1 whitespace-pre-wrap">{j.customerNotes}</p>
          </div>
        )}
        <Field label="Notes shown to the customer" id="sj-tnotes">
          <Textarea
            id="sj-tnotes"
            rows={2}
            disabled={closed}
            value={v.teamNotes}
            onChange={(e) => set("teamNotes", e.target.value)}
          />
        </Field>
        <Field
          label="Internal notes (never shown to the customer)"
          id="sj-inotes"
        >
          <Textarea
            id="sj-inotes"
            rows={2}
            disabled={closed}
            value={v.internalNotes}
            onChange={(e) => set("internalNotes", e.target.value)}
          />
        </Field>
        {v.status === "DONE" && (() => {
          const hasBefore = v.beforeScanId.trim().length > 0;
          const hasAfter = v.afterScanId.trim().length > 0;
          const missingPlatforms = j.platforms.filter(
            (p) => (v[`note:${p}`] ?? "").trim() === "",
          );
          const hasWaiver = v.waiver.trim().length > 0;
          const fixesApproved = Boolean(j.agreedFixesApproval);
          const unresolvedDnsChanges = j.dnsActivity.changes.filter(
            (c) => !c.revertedAt && c.status !== "VERIFIED",
          ).length;
          const unresolvedSuffix = unresolvedDnsChanges === 1 ? "" : "s";
          const unresolvedLabel =
            unresolvedDnsChanges === 0
              ? "No pending or failed Cloudflare DNS changes"
              : `${unresolvedDnsChanges} unresolved Cloudflare DNS change${unresolvedSuffix}`;
          const missingPlatformSuffix = hasWaiver ? " (waiver provided)" : "";
          const platformEvidenceLabel =
            missingPlatforms.length === 0
              ? "Evidence note recorded for every platform"
              : `Platform evidence missing: ${missingPlatforms.join(", ")}${missingPlatformSuffix}`;
          const checklist = [
            { label: "Before scan ID entered", ok: hasBefore },
            { label: "After scan ID entered", ok: hasAfter },
            {
              label: fixesApproved
                ? `Agreed fixes approved by customer (${new Date(j.agreedFixesApproval!.approvedAt).toLocaleDateString()})`
                : "Customer approval of agreed fixes pending",
              ok: fixesApproved,
            },
            { label: unresolvedLabel, ok: unresolvedDnsChanges === 0 },
            {
              label: platformEvidenceLabel,
              ok: missingPlatforms.length === 0 || hasWaiver,
            },
          ];
          return (
            <>
              <Alert variant="warning">
                <p>
                  Completing needs both scan IDs, the customer&apos;s approval of
                  the agreed fixes, no pending or failed DNS changes, an after-scan
                  newer than the last DNS change, and a platform note for each
                  platform. It freezes the completion report the customer sees and
                  closes the job.
                </p>
                <ul className="mt-2 space-y-1 text-caption">
                  {checklist.map((item) => (
                    <li key={item.label}>
                      <span className={item.ok ? "font-semibold text-pass" : "font-semibold"}>
                        {item.ok ? "✓" : "○"}
                      </span>{" "}
                      {item.label}
                    </li>
                  ))}
                </ul>
              </Alert>
              <Field
                label="Waiver reason (only if a platform note cannot be recorded; audited)"
                id="sj-waiver"
              >
                <Input
                  id="sj-waiver"
                  maxLength={500}
                  value={v.waiver}
                  onChange={(e) => set("waiver", e.target.value)}
                />
              </Field>
            </>
          );
        })()}
        {!closed && (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" loading={save.isPending}>
              Save changes
            </Button>
            {form !== null && (
              <span className="text-caption font-medium text-on-warn-container">
                Unsaved changes
              </span>
            )}
          </div>
        )}
      </form>
        <ConfirmDialog
        open={confirmTerminal}
        title={v.status === "DONE" ? "Mark this job as done?" : "Cancel this job?"}
        description="This closes the job and it can no longer be changed."
        confirmLabel={v.status === "DONE" ? "Mark as done" : "Cancel job"}
        variant={v.status === "DONE" ? "primary" : "danger"}
        isPending={save.isPending}
        onCancel={() => setConfirmTerminal(false)}
        onConfirm={() => {
          setConfirmTerminal(false);
          submit();
        }}
      />
      <ServiceJobDnsSection
        jobId={j.id}
        domainName={j.domainName}
        closed={closed}
        onChanged={() => {
          void qc.invalidateQueries({ queryKey: ["admin", "service-job", jobId] });
        }}
      />
    </Card>
  );
}

function ServiceJobDnsSection({
  jobId,
  domainName,
  closed,
  onChanged,
}: Readonly<{
  jobId: string;
  domainName: string | null;
  closed: boolean;
  onChanged: () => void;
}>) {
  const qc = useQueryClient();
  const fixes = useQuery({
    queryKey: ["admin-dns-fixes", "service-job", jobId],
    queryFn: () => adminFetchDnsFixes({ serviceJobId: jobId, pageSize: 20 }),
  });
  const ensure = useMutation({
    mutationFn: () => adminEnsureDnsFixForJob(jobId),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["admin-dns-fixes"] });
      onChanged();
    },
  });
  const items = fixes.data?.items ?? [];
  const hasOpen = items.some(
    (p) => p.status === "REQUESTED" || p.status === "PROPOSED",
  );
  return (
    <div className="mt-6 space-y-3 border-t border-outline-subtle pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-body font-semibold text-on-surface">
            Cloudflare DNS fix workspace
          </h3>
          <p className="text-caption text-on-surface-muted">
            Preview, propose, or apply Cloudflare DNS fixes for this job.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!closed && !hasOpen && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              loading={ensure.isPending}
              onClick={() => ensure.mutate()}
            >
              Open DNS fix workspace
            </Button>
          )}
          {domainName && (
            <Link
              href={`/admin/dns-fixes?q=${encodeURIComponent(domainName)}`}
              className="text-caption text-primary underline-offset-2 hover:underline"
            >
              View in DNS Fix Requests →
            </Link>
          )}
        </div>
      </div>
      {ensure.error && (
        <Alert variant="error">
          {ensure.error instanceof Error
            ? ensure.error.message
            : "Could not open DNS fix workspace."}
        </Alert>
      )}
      {fixes.isLoading && (
        <SkeletonRows rows={2} label="Loading DNS fix workspace" />
      )}
      {fixes.isError && (
        <Alert
          variant="error"
          action={
            <Button size="sm" variant="secondary" onClick={() => void fixes.refetch()}>
              Retry
            </Button>
          }
        >
          Could not load the DNS fix workspace for this job.
        </Alert>
      )}
      {!fixes.isLoading && !fixes.isError && items.length === 0 && (
        <p className="text-body-sm text-on-surface-muted">
          No DNS fix requests are linked to this job yet.
          {!closed && " Click “Open DNS fix workspace” to preview or propose Cloudflare changes."}
        </p>
      )}
      {items.map((p) => (
        <DnsFixProposalCard
          key={p.id}
          p={p}
          onChanged={() => {
            void qc.invalidateQueries({
              queryKey: ["admin-dns-fixes", "service-job", jobId],
            });
            onChanged();
          }}
        />
      ))}
    </div>
  );
}

function Field({
  label,
  id,
  children,
}: Readonly<{ label: string; id: string; children: React.ReactNode }>) {
  return (
    <div>
      <label
        htmlFor={id}
        className="block text-caption font-semibold text-on-surface-subtle"
      >
        {label}
      </label>
      {children}
    </div>
  );
}
