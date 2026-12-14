'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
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

function formatScanTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function ScanScore({ scan }: Readonly<{ scan: RecentScanRow }>) {
  if (scan.scoreTotal === null) {
    return <span className="text-on-surface-muted">—</span>;
  }
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-mono text-body-sm font-semibold tabular-nums text-on-surface">
      {scan.scoreTotal}
      <span className="font-normal text-on-surface-muted">/100</span>
      {scan.grade && (
        <span className="rounded bg-surface-muted px-1.5 py-0.5 text-caption font-bold">
          {scan.grade}
        </span>
      )}
    </span>
  );
}

const recentScanColumns: DataTableColumn<RecentScanRow>[] = [
  {
    id: 'domain',
    header: 'Domain',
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
    className: 'whitespace-nowrap tabular-nums text-on-surface-muted',
    cell: (scan) => <time dateTime={scan.createdAt}>{formatScanTime(scan.createdAt)}</time>,
  },
  {
    id: 'score',
    header: 'Score',
    align: 'right',
    cell: (scan) => <ScanScore scan={scan} />,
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
    className: 'break-all font-mono text-caption font-semibold text-on-surface',
    cell: (event) => event.action,
  },
  {
    id: 'actor',
    header: 'Actor',
    className: 'text-caption text-on-surface-muted',
    cell: (event) => `${event.actorEmail ?? 'System'} · ${event.entityType}`,
  },
  {
    id: 'time',
    header: 'Timestamp',
    align: 'right',
    className: 'text-caption tabular-nums text-on-surface-muted',
    cell: (event) => new Date(event.createdAt).toLocaleString(),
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
}: Readonly<{
  isLoading: boolean;
  error: unknown;
  scans: RecentScanRow[];
}>) {
  return (
    <Card className="overflow-hidden p-0">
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
        emptyTitle="No scans recorded yet"
      />
    </Card>
  );
}

function RecentAuditCard({
  isLoading,
  error,
  events,
}: Readonly<{
  isLoading: boolean;
  error: unknown;
  events: RecentAuditRow[];
}>) {
  return (
    <Card className="p-0 overflow-hidden">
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
              className={`cursor-pointer rounded-full px-3 py-1 text-caption font-semibold transition-colors ${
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
            href="/admin/monitoring"
            className="text-body-sm tabular-nums text-primary hover:underline"
          >
            {ov
              ? `${ov.totalDomains} total · ${ov.activeMonitors} monitors · ${ov.pendingAlerts} alerts →`
              : 'Monitoring →'}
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
        />
        <RecentAuditCard
          isLoading={recentAuditQuery.isLoading}
          error={recentAuditQuery.error}
          events={recentAudit}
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
