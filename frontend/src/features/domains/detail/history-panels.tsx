"use client";

import { StatusBadge } from "@/components/ui/badge";
import { humanizeEnum } from "@/features/notifications/alert-labels";
import { Button,getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { SkeletonRows } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import {
MonitoringFindingItem
} from "@/features/protection/api/protection.api";
import {
GitCompareArrows
} from "lucide-react";
import Link from "next/link";

import { MonitoringHistoryItem,RelatedScanItem } from "./types";

export function getFindingBadgeStatus(
  classification: MonitoringFindingItem["classification"],
): string {
  if (classification === "SECURITY_DEGRADATION") return "FAIL";
  if (classification === "SECURITY_IMPROVEMENT") return "PASS";
  if (
    classification === "ASSESSMENT_UNAVAILABLE" ||
    classification === "TEMPORARY_LOOKUP_FAILURE"
  ) {
    return "NOT_ASSESSED";
  }
  return "WARN";
}


export function FindingsCard({
  findings,
  isLoading,
  error,
  isFetching,
  page,
  limit,
  total,
  onPageChange,
}: Readonly<{
  findings: MonitoringFindingItem[];
  isLoading: boolean;
  error: unknown;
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
          : "Unable to load monitoring findings."}
      </p>
    );
  } else if (isLoading) {
    content = (
      <div className="mt-3"><SkeletonRows rows={2} label="Loading monitoring findings" /></div>
    );
  } else if (findings.length === 0) {
    content = (
      <EmptyState title="No DNS or security configuration changes detected yet." className="mt-3 py-6" />
    );
  } else {
    content = (
      <div className="mt-4 space-y-3">
        {findings.map((f) => (
          <div
            key={f.id}
            className="rounded-lg border border-outline-subtle bg-surface-subtle p-3.5 text-body-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={getFindingBadgeStatus(f.classification)} />
                <span className="font-mono text-caption font-semibold text-on-surface-muted">
                  {humanizeEnum(f.checkType)} · {humanizeEnum(f.classification)} · {humanizeEnum(f.severity)}
                </span>
              </div>
              <span className="text-caption text-on-surface-muted">
                {new Date(f.createdAt).toLocaleString()}
              </span>
            </div>
            <p className="mt-1.5 font-semibold text-on-surface">{f.title}</p>
            <p className="mt-0.5 text-on-surface-subtle">{f.description}</p>
            {(f.previousValue || f.newValue) && (
              <p className="mt-1.5 font-mono text-caption text-on-surface-muted break-all">
                {f.previousValue ?? "none"} → {f.newValue ?? "none"}
              </p>
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <Card>
      <h2 className="text-h3 font-semibold text-on-surface">
        Detected Changes &amp; Findings
      </h2>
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

export function DomainHealthTimelineCard({
  scans,
  isLoading,
  onCompareWithPrevious,
}: Readonly<{
  scans: RelatedScanItem[];
  isLoading: boolean;
  onCompareWithPrevious: (baselineScanId: string, targetScanId: string) => void;
}>) {
  const scoredScans = scans.filter((s) => typeof s.scoreTotal === "number");

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-h3 font-semibold text-on-surface">
            Domain Health Timeline
          </h2>
          <p className="mt-0.5 text-caption text-on-surface-muted">
            Score and grade changes across recent scans, with one-click
            comparison against the previous scan.
          </p>
        </div>
      </div>

      {isLoading && (
        <div className="mt-3"><SkeletonRows rows={2} label="Loading health timeline" /></div>
      )}
      {!isLoading && scoredScans.length === 0 && (
        <EmptyState title="No scored scans recorded yet for this domain." className="mt-3 py-6" />
      )}
      {!isLoading && scoredScans.length > 0 && (
        <ol className="mt-4 space-y-2.5">
          {scoredScans.map((scan, index) => {
            const prevScan = scoredScans[index + 1];
            const delta =
              prevScan &&
              scan.scoreTotal !== null &&
              prevScan.scoreTotal !== null
                ? scan.scoreTotal - prevScan.scoreTotal
                : null;

            let deltaBadge: React.ReactNode = null;
            if (delta !== null && delta > 0) {
              deltaBadge = (
                <span className="rounded-full bg-pass-container px-2 py-0.5 font-mono text-caption font-semibold text-on-pass-container">
                  +{delta} pts
                </span>
              );
            } else if (delta !== null && delta < 0) {
              deltaBadge = (
                <span className="rounded-full bg-error-container px-2 py-0.5 font-mono text-caption font-semibold text-on-error-container">
                  {delta} pts
                </span>
              );
            } else if (delta === 0) {
              deltaBadge = (
                <span className="rounded-full bg-surface-muted px-2 py-0.5 font-mono text-caption font-semibold text-on-surface-muted">
                  0 pts
                </span>
              );
            }

            return (
              <li
                key={scan.scanId}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-subtle bg-surface-subtle px-4 py-2.5 text-body-sm"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-mono font-bold text-on-surface">
                    {scan.scoreTotal}/100 ({scan.grade ?? "—"})
                  </span>
                  {deltaBadge}
                  <span className="text-caption text-on-surface-muted">
                    {new Date(scan.createdAt).toLocaleString()}
                  </span>
                </div>
                {prevScan && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      onCompareWithPrevious(prevScan.scanId, scan.scanId)
                    }
                  >
                    <GitCompareArrows
                      className="h-3.5 w-3.5"
                      aria-hidden="true"
                    />
                    <span>Compare with previous</span>
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}

export function RelatedScansCard({
  scans,
  isLoading,
  error,
  isFetching,
  page,
  limit,
  total,
  onPageChange,
}: Readonly<{
  scans: RelatedScanItem[];
  isLoading: boolean;
  error: unknown;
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
          : "Unable to load related scans."}
      </p>
    );
  } else if (isLoading) {
    content = (
      <div className="mt-3"><SkeletonRows rows={2} label="Loading related scans" /></div>
    );
  } else if (scans.length === 0) {
    content = (
      <EmptyState title="No claimed scans found for this domain yet." className="mt-3 py-6" />
    );
  } else {
    content = (
      <div className="mt-3 space-y-2">
        {scans.map((scan) => (
          <div
            key={scan.scanId}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-subtle px-4 py-2.5 text-body-sm"
          >
            <div className="flex items-center gap-3">
              <StatusBadge status={scan.status} />
              <span className="font-mono font-semibold text-on-surface">
                {scan.scoreTotal !== null
                  ? `${scan.scoreTotal}/100 (${scan.grade ?? "—"})`
                  : "Unscored"}
              </span>
              <span className="text-caption text-on-surface-muted">
                {new Date(scan.createdAt).toLocaleString()}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Link
                href={`/dashboard/scans/${scan.scanId}`}
                className={getButtonClassName("secondary", "sm")}
              >
                View Report
              </Link>
              {scan.status === "COMPLETE" ? (
                <Link
                  href={`/dashboard/fix-wizard/${scan.scanId}`}
                  className={getButtonClassName("secondary", "sm")}
                >
                  Fix Wizard
                </Link>
              ) : (
                <span
                  aria-disabled="true"
                  title="Fix Wizard is available once the scan has completed."
                  className={`${getButtonClassName("secondary", "sm")} cursor-not-allowed opacity-50`}
                >
                  Fix Wizard
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <Card>
      <h2 className="text-h3 font-semibold text-on-surface">
        Related Claimed Scans
      </h2>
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

/** Max points requested for the chart (backend pagination limit is 100). */
export const SCORE_CHART_LIMIT = 100;

const formatChartDate = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/**
 * Score history over a real time axis. It is fed by its own query (not the paginated run list),
 * so paging the list never changes the chart. `history` is newest-first as returned by the API.
 */
export function ScoreHistoryChart({
  history,
  isLoading = false,
  isError = false,
  onRetry,
}: Readonly<{
  history: MonitoringHistoryItem[];
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
}>) {
  if (isLoading) {
    return (
      <div className="mt-3">
        <SkeletonRows rows={2} label="Loading score history" />
      </div>
    );
  }
  if (isError) {
    return (
      <p role="alert" className="mt-3 text-caption text-error">
        Could not load the score history chart.{" "}
        {onRetry && (
          <button type="button" onClick={onRetry} className="font-semibold underline">
            Retry
          </button>
        )}
      </p>
    );
  }
  const points = history
    .filter(
      (item) =>
        item.score !== null ||
        item.deliveryScore !== null ||
        item.securityScore !== null,
    )
    .map((item) => ({ ...item, t: new Date(item.createdAt).getTime() }))
    .filter((item) => Number.isFinite(item.t))
    .sort((x, y) => x.t - y.t);
  if (points.length < 2) {
    return (
      <p className="mt-3 text-caption text-on-surface-muted">
        At least two stored scans are required to draw a score history chart.
      </p>
    );
  }
  const width = 700;
  const height = 220;
  const first = points[0].t;
  const last = points[points.length - 1].t;
  const span = Math.max(1, last - first);
  const series = [
    {
      label: "Overall",
      key: "score" as const,
      color: "var(--color-on-surface)",
    },
    {
      label: "Delivery",
      key: "deliveryScore" as const,
      color: "var(--color-primary)",
    },
    {
      label: "Security",
      key: "securityScore" as const,
      color: "var(--color-pass)",
    },
  ];
  const makePolyline = (key: "score" | "deliveryScore" | "securityScore") =>
    points
      .filter((item) => item[key] !== null)
      .map((item) => {
        const x = ((item.t - first) / span) * width;
        const y = height - ((item[key] ?? 0) / 100) * height;
        return `${x},${y}`;
      })
      .join(" ");

  return (
    <div className="mt-4">
      <p className="text-caption text-on-surface-muted" data-testid="score-chart-range">
        Showing the {points.length} most recent stored scans, from{" "}
        {formatChartDate(first)} to {formatChartDate(last)}.
      </p>
      <div className="mt-2 flex flex-wrap gap-4 text-caption text-on-surface-muted">
        {series.map((item) => (
          <span key={item.label}>
            <span
              className="mr-1 inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: item.color }}
            />
            {item.label}
          </span>
        ))}
      </div>
      <div className="mt-2 overflow-x-auto">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`Overall, delivery and security score history from ${formatChartDate(first)} to ${formatChartDate(last)}`}
          className="min-w-[700px]"
        >
          {[0, 25, 50, 75, 100].map((tick) => (
            <line
              key={tick}
              x1="0"
              x2={width}
              y1={height - (tick / 100) * height}
              y2={height - (tick / 100) * height}
              stroke="currentColor"
              strokeOpacity="0.12"
            />
          ))}
          {series.map((item) => (
            <polyline
              key={item.label}
              points={makePolyline(item.key)}
              fill="none"
              stroke={item.color}
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
        </svg>
      </div>
      <div className="mt-1 flex justify-between text-caption text-on-surface-muted" aria-hidden="true">
        <span>{formatChartDate(first)}</span>
        <span>{formatChartDate(last)}</span>
      </div>
    </div>
  );
}

