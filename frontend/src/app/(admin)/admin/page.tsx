'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { DateCell, ScoreCell } from '@/components/ui/table-cells';
import { apiRequest } from '@/lib/api/client';

type OverviewWindow = '24h' | '7d' | '30d' | 'all';

interface AdminOverview {
  totalUsers: number;
  totalDomains: number;
  verifiedDomains: number;
  totalScans: number;
  activeMonitors: number;
  pendingAlerts: number;
  window?: OverviewWindow;
  windowScans?: number;
  windowFailedScans?: number;
  windowNewUsers?: number;
  lastMonitoringRunAt?: string | null;
}

interface RecentScanRow {
  scanId: string;
  domain: string;
  status: string;
  scoreTotal: number | null;
  grade: string | null;
  ownerEmail: string | null;
  createdAt: string;
}

interface RecentAuditRow {
  id: string;
  action: string;
  entityType: string;
  actorEmail: string | null;
  createdAt: string;
}

const recentScanColumns: DataTableColumn<RecentScanRow>[] = [
  {
    id: 'domain',
    header: 'Domain',
    primary: true,
    className: 'break-all font-mono font-semibold text-on-surface',
    cell: (scan) => <span title={scan.domain}>{scan.domain}</span>,
  },
  {
    id: 'owner',
    header: 'Owner',
    className: 'break-all text-on-surface-subtle',
    cell: (scan) => (
      <span title={scan.ownerEmail ?? 'Anonymous'}>{scan.ownerEmail ?? 'Anonymous'}</span>
    ),
  },
  {
    id: 'scanned',
    header: 'Scanned',
    cell: (scan) => <DateCell value={scan.createdAt} />,
  },
  {
    id: 'score',
    header: 'Score',
    align: 'right',
    cell: (scan) => <ScoreCell score={scan.scoreTotal} grade={scan.grade} />,
  },
  {
    id: 'status',
    header: 'Status',
    align: 'right',
    cell: (scan) => <StatusBadge status={scan.status} />,
  },
];

const recentAuditColumns: DataTableColumn<RecentAuditRow>[] = [
  {
    id: 'action',
    header: 'Action',
    primary: true,
    className: 'break-all font-mono text-caption font-semibold text-on-surface',
    cell: (event) => event.action,
  },
  {
    id: 'actor',
    header: 'Actor',
    className: 'break-all text-caption text-on-surface-subtle',
    cell: (event) => event.actorEmail ?? 'System',
  },
  {
    id: 'entity',
    header: 'Entity',
    className: 'font-mono text-caption text-on-surface-muted',
    cell: (event) => event.entityType,
  },
  {
    id: 'time',
    header: 'Timestamp',
    align: 'right',
    cell: (event) => <DateCell value={event.createdAt} />,
  },
];

function errorText(error: unknown, fallback: string): string | null {
  if (!error) return null;
  return error instanceof Error ? error.message : fallback;
}

function RecentScansCard({
  isLoading,
  error,
  scans,
  onRetry,
}: Readonly<{
  isLoading: boolean;
  error: unknown;
  scans: RecentScanRow[];
  onRetry: () => void;
}>) {
  return (
    <Card className="overflow-hidden" padding="none">
      <div className="flex items-center justify-between gap-3 border-b border-outline-subtle px-4 py-3.5 sm:px-5">
        <h2 className="text-body font-semibold text-on-surface">
          Latest Domain Scans
        </h2>
        <Link
          href="/admin/scans"
          className="shrink-0 text-caption font-medium text-primary hover:underline"
        >
          All Scans →
        </Link>
      </div>
      <DataTable
        caption="Most recent domain scans"
        columns={recentScanColumns}
        rows={scans}
        getRowKey={(scan) => scan.scanId}
        isLoading={isLoading}
        loadingLabel="Loading recent scans"
        error={errorText(error, 'Unable to load recent scans.')}
        onRetry={onRetry}
        emptyTitle="No scans recorded yet"
      />
    </Card>
  );
}

function RecentAuditCard({
  isLoading,
  error,
  events,
  onRetry,
}: Readonly<{
  isLoading: boolean;
  error: unknown;
  events: RecentAuditRow[];
  onRetry: () => void;
}>) {
  return (
    <Card className="overflow-hidden" padding="none">
      <div className="flex items-center justify-between border-b border-outline-subtle px-5 py-3.5">
        <h2 className="text-body font-semibold text-on-surface">
          Latest Audit Events
        </h2>
        <Link
          href="/admin/audit-logs"
          className="text-caption font-medium text-primary hover:underline"
        >
          View all →
        </Link>
      </div>
      <DataTable
        caption="Most recent audit events"
        columns={recentAuditColumns}
        rows={events}
        getRowKey={(event) => event.id}
        isLoading={isLoading}
        loadingLabel="Loading audit events"
        error={errorText(error, 'Unable to load audit events.')}
        onRetry={onRetry}
        emptyTitle="No audit events recorded yet"
      />
    </Card>
  );
}

function AdminOverviewContent() {
  const [windowRange, setWindowRange] = useState<OverviewWindow>('24h');

  const overviewQuery = useQuery({
    queryKey: ['admin-overview', windowRange],
    queryFn: () =>
      apiRequest<AdminOverview>(`/admin/overview?window=${windowRange}`),
  });

  const recentScansQuery = useQuery({
    queryKey: ['admin-overview-scans'],
    queryFn: () =>
      apiRequest<{ items: RecentScanRow[] }>('/admin/scans?limit=5&page=1'),
    refetchInterval: 10_000,
  });

  const recentAuditQuery = useQuery({
    queryKey: ['admin-overview-audit'],
    queryFn: () =>
      apiRequest<{ items: RecentAuditRow[] }>(
        '/admin/audit-logs?limit=5&page=1',
      ),
  });

  const ov = overviewQuery.data;
  // Never show a zero when the API failed: "—" plus an explicit error state.
  const tileValue = (value: number | undefined) =>
    overviewQuery.isLoading ? '...' : (value ?? '—');
  const recentScans = recentScansQuery.data?.items ?? [];
  const recentAudit = recentAuditQuery.data?.items ?? [];

  return (
    <>
      {overviewQuery.error && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-body-sm font-medium text-on-error-container"
        >
          {overviewQuery.error instanceof Error
            ? overviewQuery.error.message
            : 'Unable to load platform overview metrics.'}
        </div>
      )}

      <p className="text-caption text-on-surface-muted" aria-live="polite">
        {overviewQuery.error
          ? 'Platform metrics unavailable. Showing no figures rather than zeros.'
          : overviewQuery.dataUpdatedAt
            ? `As of ${new Date(overviewQuery.dataUpdatedAt).toLocaleTimeString()}`
            : 'Loading platform metrics…'}
        {overviewQuery.error && (
          <button
            type="button"
            onClick={() => void overviewQuery.refetch()}
            className="ml-2 cursor-pointer font-medium text-primary hover:underline"
          >
            Retry
          </button>
        )}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-body-sm text-on-surface-muted">
          Activity window for scan &amp; sign-up counts:
        </span>
        <div
          role="group"
          aria-label="Overview time range"
          className="inline-flex rounded-full border border-outline-subtle bg-surface p-1"
        >
          {(['24h', '7d', '30d', 'all'] as const).map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => setWindowRange(w)}
              aria-pressed={windowRange === w}
              className={`cursor-pointer rounded-full px-3 py-1 text-caption font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                windowRange === w
                  ? 'bg-primary text-on-primary'
                  : 'text-on-surface-muted hover:text-on-surface'
              }`}
            >
              {w === 'all' ? 'All-time' : w}
            </button>
          ))}
        </div>
      </div>

      {/* 4 KPI Cards */}
      <section
        aria-label="Platform KPIs"
        className="grid grid-cols-1 items-stretch gap-5 sm:grid-cols-2 xl:grid-cols-4"
      >
        <Card className="flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
              Total Users
            </span>
            <span className="text-caption text-on-surface-muted">
              {ov ? `+${ov.windowNewUsers ?? 0} (${windowRange})` : '—'}
            </span>
          </div>
          <span className="font-display text-[32px] font-bold leading-10 tabular-nums text-on-surface">
            {tileValue(ov?.totalUsers)}
          </span>
          <Link
            href="/admin/users"
            className="inline-flex items-center gap-1 text-body-sm font-medium text-primary hover:underline"
          >
            <span>Manage users &amp; roles</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </Card>

        <Card className="flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
              Active Monitors
            </span>
            <span className="text-caption text-on-surface-muted">All-time</span>
          </div>
          <span className="font-display text-[32px] font-bold leading-10 tabular-nums text-on-surface">
            {tileValue(ov?.activeMonitors)}
          </span>
          <Link
            href="/admin/monitoring"
            className="inline-flex items-center gap-1 text-body-sm font-medium text-primary hover:underline"
          >
            <span>View monitoring</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </Card>

        <Card className="flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
              Scans ({windowRange})
            </span>
            <span className="text-caption text-error">
              {ov ? `${ov.windowFailedScans ?? 0} failed` : '—'}
            </span>
          </div>
          <span className="font-display text-[32px] font-bold leading-10 tabular-nums text-on-surface">
            {tileValue(ov?.windowScans ?? ov?.totalScans)}
          </span>
          <Link
            href="/admin/scans"
            className="inline-flex items-center gap-1 text-body-sm font-medium text-primary hover:underline"
          >
            <span>{ov ? `All ${ov.totalScans} platform scans` : 'All platform scans'}</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </Card>

        <Card className="flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
              Verified Domains
            </span>
            <span className="text-caption text-on-surface-muted">Active</span>
          </div>
          <span className="font-display text-[32px] font-bold leading-10 tabular-nums text-on-surface">
            {tileValue(ov?.verifiedDomains)}
          </span>
          <Link
            href="/admin/domains"
            className="text-body-sm tabular-nums text-primary hover:underline"
          >
            {ov
              ? `${ov.totalDomains} total · ${ov.activeMonitors} monitors · ${ov.pendingAlerts} alerts →`
              : 'View domains →'}
          </Link>
        </Card>
      </section>

      {/* Recent Scans & Recent Audit Events */}
      {/* The scans table needs the full width; audit events sit below it. */}
      <div className="grid grid-cols-1 gap-6">
        <RecentScansCard
          isLoading={recentScansQuery.isLoading}
          error={recentScansQuery.error}
          scans={recentScans}
          onRetry={() => void recentScansQuery.refetch()}
        />
        <RecentAuditCard
          isLoading={recentAuditQuery.isLoading}
          error={recentAuditQuery.error}
          events={recentAudit}
          onRetry={() => void recentAuditQuery.refetch()}
        />
      </div>
    </>
  );
}

export default function AdminOverviewPage() {
  return (
    <AdminOverviewContent />
  );
}
