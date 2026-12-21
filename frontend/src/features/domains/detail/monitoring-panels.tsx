"use client";

import { StatusBadge } from "@/components/ui/badge";
import { humanizeEnum } from "@/features/notifications/alert-labels";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { SkeletonRows } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Pagination } from "@/components/ui/pagination";
import {
LookalikeDomainItem,
LookalikeStatus
} from "@/features/protection/api/protection.api";
import {
MonitoringScheduleEditor,
ScheduleDraft,
describeSchedule
} from "@/features/protection/components/monitoring-schedule-editor";
import { useEntitlements } from "@/features/billing/use-billing";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { MonitoringProtectNotice } from "@/features/billing/components/feature-gate-notices";
import { formatNextScan } from "@/lib/monitoring/format-next-scan";
import {
Activity,
Lock,
Pause,
Play
} from "lucide-react";
import { useState } from "react";

import { ScoreHistoryChart } from "./history-panels";
import { MonitoringHistoryItem,MonitoringStatus } from "./types";

export function getMonitoringStatusLabel(
  monitoring: MonitoringStatus | undefined,
): string {
  if (monitoring?.status) {
    return monitoring.status;
  }
  if (monitoring?.active) {
    return monitoring.lastState ?? "ACTIVE";
  }
  return "PAUSED";
}

export function MonitoringActionControls({
  isVerified,
  canEdit,
  mon,
  isMonitorPending,
  isPreflightPending,
  schedule,
  onScheduleChange,
  onPreflight,
  onMonitorAction,
}: Readonly<{
  isVerified: boolean;
  canEdit: boolean;
  mon: MonitoringStatus | undefined;
  isMonitorPending: boolean;
  isPreflightPending: boolean;
  schedule: ScheduleDraft;
  onScheduleChange: (next: ScheduleDraft) => void;
  onPreflight: () => void;
  onMonitorAction: (action: MonitorAction) => void;
}>) {
  const [confirmDisableOpen, setConfirmDisableOpen] = useState(false);

  if (!isVerified) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-muted px-3 py-1 text-caption font-semibold text-on-surface-muted">
        <Lock className="h-3.5 w-3.5" /> Verify Domain First
      </span>
    );
  }

  if (!canEdit) {
    return (
      <span className="text-caption text-on-surface-muted">
        Monitoring status: {getMonitoringStatusLabel(mon)}. A workspace member
        with edit access can change monitoring settings.
      </span>
    );
  }

  if (!mon?.enabled) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <MonitoringScheduleEditor
          draft={schedule}
          onChange={onScheduleChange}
          disabled={isMonitorPending}
          intervalLabel="Monitoring check interval"
        />
        <Button
          size="sm"
          variant="secondary"
          onClick={onPreflight}
          disabled={isPreflightPending}
        >
          {isPreflightPending ? "Checking..." : "Run Preflight Check"}
        </Button>
        <Button
          size="sm"
          onClick={() => onMonitorAction("enable")}
          disabled={isMonitorPending}
        >
          <Play className="h-3.5 w-3.5" />
          <span>Enable Monitoring</span>
        </Button>
      </div>
    );
  }

  const action = mon.active ? "pause" : "resume";
  const ActionIcon = mon.active ? Pause : Play;
  const actionLabel = mon.active ? "Pause" : "Resume";

  return (
    <div className="w-full sm:w-auto">
      <div className="flex flex-wrap items-center gap-2">
        <MonitoringScheduleEditor
          draft={schedule}
          onChange={onScheduleChange}
          disabled={isMonitorPending}
          intervalLabel="Update monitoring check interval"
        />
        <Button
          size="sm"
          variant="secondary"
          onClick={() => onMonitorAction("updateSchedule")}
          disabled={
            isMonitorPending || schedule.intervalHours === (mon.intervalHours ?? 24)
          }
          title={
            schedule.intervalHours === (mon.intervalHours ?? 24)
              ? "Pick a different frequency to update the schedule"
              : undefined
          }
        >
          Update Schedule
        </Button>
        <Button
          size="sm"
          variant={mon.active ? "secondary" : "primary"}
          onClick={() => onMonitorAction(action)}
          disabled={isMonitorPending}
        >
          <ActionIcon className="h-3.5 w-3.5" />
          <span>{actionLabel}</span>
        </Button>
        {mon.active && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => onMonitorAction("runNow")}
            disabled={isMonitorPending}
          >
            Check Now
          </Button>
        )}
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setConfirmDisableOpen(true)}
          disabled={isMonitorPending}
        >
          Disable
        </Button>
      </div>
      <ConfirmDialog
        open={confirmDisableOpen}
        title="Disable continuous monitoring?"
        description="Scheduled checks will stop for this domain. Existing scan history will be preserved."
        confirmLabel="Disable Monitoring"
        variant="danger"
        isPending={isMonitorPending}
        onCancel={() => setConfirmDisableOpen(false)}
        onConfirm={() => {
          setConfirmDisableOpen(false);
          onMonitorAction("disable");
        }}
      />
    </div>
  );
}

export interface MonitorNotice {
  kind: "success" | "error";
  text: string;
}

export type MonitorAction =
  | "enable"
  | "pause"
  | "resume"
  | "disable"
  | "updateSchedule"
  | "runNow";

export function MonitoringControlCard({
  isVerified,
  canEdit,
  mon,
  isLoading,
  error,
  isMonitorPending,
  isPreflightPending,
  preflightResult,
  schedule,
  notice,
  checkInProgress,
  onScheduleChange,
  onPreflight,
  onMonitorAction,
}: Readonly<{
  isVerified: boolean;
  canEdit: boolean;
  mon: MonitoringStatus | undefined;
  isLoading: boolean;
  error: unknown;
  isMonitorPending: boolean;
  isPreflightPending: boolean;
  preflightResult: Record<string, unknown> | null;
  schedule: ScheduleDraft;
  notice: MonitorNotice | null;
  checkInProgress: boolean;
  onScheduleChange: (next: ScheduleDraft) => void;
  onPreflight: () => void;
  onMonitorAction: (action: MonitorAction) => void;
}>) {
  const { activeWorkspace } = useActiveWorkspace();
  const entitlements = useEntitlements(activeWorkspace?.id).data;
  const unentitled =
    entitlements !== undefined && !entitlements.scheduledMonitoring;
  // Locked preview: the plan is confirmed Free and nothing was ever set up, so show the benefit
  // and the upgrade path instead of controls that can only fail.
  const locked =
    unentitled &&
    !mon?.enabled &&
    !mon?.monitoringDomainId;
  if (locked) {
    return (
      <Card>
        <div className="flex flex-col items-start gap-3">
          <div className="flex items-center gap-2">
            <Activity className="h-5 w-5 text-primary" aria-hidden="true" />
            <h2 className="text-h3 font-semibold text-on-surface">Continuous Domain Monitoring</h2>
          </div>
          <MonitoringProtectNotice className="w-full" />
        </div>
      </Card>
    );
  }

  let statusMessage: React.ReactNode = null;
  if (error) {
    statusMessage = (
      <p role="alert" className="mt-4 text-body-sm text-error">
        {error instanceof Error
          ? error.message
          : "Unable to load monitoring status."}
      </p>
    );
  } else if (isLoading) {
    statusMessage = (
      <div className="mt-4"><SkeletonRows rows={2} label="Loading monitoring status" /></div>
    );
  }

  return (
    <Card>
      <div className="flex flex-col items-start gap-3">
        <div className="flex items-center gap-2">
          <Activity className="h-5 w-5 text-primary" aria-hidden="true" />
          <h2 className="text-h3 font-semibold text-on-surface">
            Continuous Domain Monitoring
          </h2>
        </div>
        {(!mon?.enabled || unentitled) && (
          <MonitoringProtectNotice className="w-full" />
        )}
        {!unentitled && (
          <MonitoringActionControls
            isVerified={isVerified}
            canEdit={canEdit}
            mon={mon}
            isMonitorPending={isMonitorPending}
            isPreflightPending={isPreflightPending}
            schedule={schedule}
            onScheduleChange={onScheduleChange}
            onPreflight={onPreflight}
            onMonitorAction={onMonitorAction}
          />
        )}
      </div>

      {(mon?.enabled || mon?.monitoringDomainId) && (
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-4">
          <div className="rounded-lg bg-surface-subtle p-3">
            <p className="text-caption font-semibold uppercase text-on-surface-muted">
              Protection Status
            </p>
            <p className="mt-1 font-mono text-body font-bold text-on-surface">
              {getMonitoringStatusLabel(mon)}
            </p>
            <p className="mt-0.5 text-caption text-on-surface-muted">
              {describeSchedule(mon)}
              {mon.consecutiveFailures
                ? ` · ${mon.consecutiveFailures} failures`
                : ""}
            </p>
          </div>
          <div className="rounded-lg bg-surface-subtle p-3">
            <p className="text-caption font-semibold uppercase text-on-surface-muted">
              Latest Score
            </p>
            <p className="mt-1 font-mono text-body font-bold text-on-surface">
              {mon.currentScore !== null && mon.currentScore !== undefined
                ? `${mon.currentScore}/100 (${mon.currentGrade ?? "—"})`
                : "Pending first run"}
            </p>
          </div>
          <div className="rounded-lg bg-surface-subtle p-3">
            <p className="text-caption font-semibold uppercase text-on-surface-muted">
              Last Checked
            </p>
            <p className="mt-1 text-body-sm text-on-surface">
              {mon.lastScannedAt
                ? new Date(mon.lastScannedAt).toLocaleString()
                : "—"}
            </p>
          </div>
          <div className="rounded-lg bg-surface-subtle p-3">
            <p className="text-caption font-semibold uppercase text-on-surface-muted">
              Next Scheduled
            </p>
            <p className="mt-1 text-body-sm text-on-surface">
              {mon.active && !unentitled ? formatNextScan(mon.nextScanAt) : "—"}
            </p>
          </div>
        </div>
      )}

      {statusMessage}

      {checkInProgress && (
        <p
          role="status"
          aria-live="polite"
          className="mt-4 text-body-sm text-on-surface-muted"
        >
          Check in progress… results will appear here automatically.
        </p>
      )}

      {notice && (
        <Alert variant={notice.kind === "error" ? "error" : "success"} className="mt-4">
          {notice.text}
        </Alert>
      )}

      {preflightResult && (
        <Alert variant={preflightResult.eligible === true ? "success" : "error"} className="mt-4">
          {preflightResult.eligible === true
            ? "Your domain is confirmed and ready for monitoring."
            : "We can't start monitoring yet. Please confirm you own this domain first."}
        </Alert>
      )}

      {mon?.status === "INACTIVE" && mon.monitoringDomainId && (
        <p className="mt-4 text-caption text-on-surface-muted">
          Monitoring is disabled. Saved results and schedule are kept and
          resume when you enable it again.
        </p>
      )}

    </Card>
  );
}


export function MonitoringHistoryCard({
  history,
  error,
  isLoading,
  isFetching,
  page,
  limit,
  total,
  onPageChange,
  chartHistory,
  chartLoading = false,
  chartError = false,
  onChartRetry,
}: Readonly<{
  history: MonitoringHistoryItem[];
  /** Dedicated, non-paginated data for the score chart (independent of `page`). */
  chartHistory?: MonitoringHistoryItem[];
  chartLoading?: boolean;
  chartError?: boolean;
  onChartRetry?: () => void;
  error: unknown;
  isLoading: boolean;
  isFetching: boolean;
  page: number;
  limit: number;
  total: number;
  onPageChange: (page: number) => void;
}>) {
  let content: React.ReactNode;
  if (error) {
    content = (
      <p role="alert" className="mt-3 text-body-sm text-error">
        {error instanceof Error
          ? error.message
          : "Unable to load monitoring history."}
      </p>
    );
  } else if (isLoading) {
    content = (
      <div className="mt-3"><SkeletonRows rows={2} label="Loading monitoring history" /></div>
    );
  } else if (history.length === 0) {
    content = (
      <EmptyState title="No scheduled monitoring runs recorded yet." className="mt-3 py-6" />
    );
  } else {
    content = (
      <div className="mt-4 space-y-3">
        {history.map((item) => (
          <div
            key={item.id}
            className="rounded-lg border border-outline-subtle bg-surface-subtle p-3 text-body-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono font-semibold text-on-surface">
                {humanizeEnum(item.state)} · {item.score ?? "—"}/100 ({item.grade})
              </span>
              <span className="text-caption text-on-surface-muted">
                {new Date(item.createdAt).toLocaleString()}
              </span>
            </div>
            {item.changes && item.changes.length > 0 && (
              <ul className="mt-2 space-y-1 text-caption text-on-surface-subtle">
                {item.changes.map((change, index) => (
                  <li key={`${item.id}-${index}`}>
                    <strong>{humanizeEnum(change.checkType)}</strong> ({humanizeEnum(change.kind)}):{" "}
                    {change.previousStatus ?? "—"} → {change.newStatus}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <Card>
      <h2 className="text-h3 font-semibold text-on-surface">
        DNS &amp; Security Change History
      </h2>
      <ScoreHistoryChart
        history={chartHistory ?? history}
        isLoading={chartLoading}
        isError={chartError}
        onRetry={onChartRetry}
      />
      {content}
      <Pagination
        page={page}
        limit={limit}
        total={total}
        onPageChange={onPageChange}
        isLoading={isFetching}
      />
    </Card>
  );
}

export function getLookalikeBadge(status: LookalikeStatus): string {
  if (status === "DISMISSED" || status === "TAKEN_DOWN" || status === "OWNED")
    return "PASS";
  if (status === "REPORTED") return "FAIL";
  if (status === "REVIEWED") return "INFO";
  return "WARN";
}

export function LookalikeWatchCard({
  items,
  canEdit,
  isLoading,
  error,
  isFetching,
  page,
  limit,
  total,
  isUpdating,
  onPageChange,
  onStatusChange,
}: Readonly<{
  items: LookalikeDomainItem[];
  canEdit: boolean;
  isLoading: boolean;
  error: unknown;
  isFetching: boolean;
  page: number;
  limit: number;
  total: number;
  isUpdating: boolean;
  onPageChange: (page: number) => void;
  onStatusChange: (id: string, status: LookalikeStatus) => void;
}>) {
  let content: React.ReactNode;
  if (error) {
    content = (
      <p role="alert" className="mt-3 text-body-sm text-error">
        {error instanceof Error
          ? error.message
          : "Unable to load lookalike domain observations."}
      </p>
    );
  } else if (isLoading) {
    content = (
      <div className="mt-3"><SkeletonRows rows={2} label="Loading lookalike domain observations" /></div>
    );
  } else if (items.length === 0) {
    content = (
      <EmptyState title="No active lookalike domains observed across the sampled typo, homoglyph, TLD-swap, and brand-keyword variants yet." className="mt-3 py-6" />
    );
  } else {
    content = (
      <div className="mt-3 space-y-2.5">
        {items.map((item) => (
          <div
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-subtle bg-surface-subtle px-4 py-3 text-body-sm"
          >
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold text-on-surface">
                  {item.candidateDomain}
                </span>
                <StatusBadge status={getLookalikeBadge(item.status)} />
                <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-caption text-on-surface-muted">
                  {humanizeEnum(item.kind)}
                </span>
              </div>
              <p className="text-caption text-on-surface-subtle">
                {item.hasWeb ? "Web DNS active" : "No A record"} ·{" "}
                {item.hasMx ? "MX active (can receive email)" : "No MX"}
                {item.registeredAt
                  ? ` · Registered ${new Date(item.registeredAt).toLocaleDateString()}`
                  : ""}
                {item.registrar ? ` (${item.registrar})` : ""}
              </p>
              <p className="text-caption text-on-surface-muted">
                First seen {new Date(item.firstSeenAt).toLocaleString()} · Last
                seen {new Date(item.lastSeenAt).toLocaleString()}
              </p>
            </div>
            {canEdit && <div className="flex items-center gap-2">
              {item.status !== "REVIEWED" && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isUpdating}
                  onClick={() => onStatusChange(item.id, "REVIEWED")}
                >
                  Mark Reviewed
                </Button>
              )}
              {item.status !== "DISMISSED" && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isUpdating}
                  onClick={() => onStatusChange(item.id, "DISMISSED")}
                >
                  Ignore
                </Button>
              )}
              {item.status !== "OWNED" && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isUpdating}
                  onClick={() => onStatusChange(item.id, "OWNED")}
                >
                  This is mine
                </Button>
              )}
            </div>}
          </div>
        ))}
      </div>
    );
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-h3 font-semibold text-on-surface">
          Lookalike Domain Watch ({total})
        </h2>
      </div>
      <p className="mt-1 text-caption text-on-surface-muted">
        Checks a bounded deterministic sample of typo, homoglyph, TLD-swap, and
        seller-keyword variants via DNS and RDAP; not an internet-wide registry
        scan.
      </p>
      {content}
      <Pagination
        page={page}
        limit={limit}
        total={total}
        onPageChange={onPageChange}
        isLoading={isFetching}
      />
    </Card>
  );
}

