'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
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
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-mono text-[13px] font-semibold tabular-nums text-on-surface">
      {scan.scoreTotal}
      <span className="font-normal text-on-surface-muted">/100</span>
      {scan.grade && (
        <span className="rounded bg-surface-muted px-1.5 py-0.5 text-[11px] font-bold">
          {scan.grade}
        </span>
      )}
    </span>
  );
}

function RecentScansTable({ scans }: Readonly<{ scans: RecentScanRow[] }>) {
  return (
    <>
      {/* Tablet and desktop: a real table with fixed, aligned columns. */}
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[640px] table-fixed text-left text-[13px]">
          <caption className="sr-only">Most recent domain scans</caption>
          <thead>
            <tr className="border-b border-outline-subtle text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
              <th scope="col" className="w-[32%] px-5 py-2.5">Domain</th>
              <th scope="col" className="w-[26%] px-3 py-2.5">Owner</th>
              <th scope="col" className="w-[19%] px-3 py-2.5">Scanned</th>
              <th scope="col" className="w-[11%] px-3 py-2.5 text-right">Score</th>
              <th scope="col" className="w-[12%] px-5 py-2.5 text-right">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-outline-subtle">
            {scans.map((scan) => (
              <tr key={scan.scanId} className="hover:bg-surface-muted/50">
                <td className="px-5 py-3">
                  <span
                    title={scan.domain}
                    className="block truncate font-mono font-semibold text-on-surface"
                  >
                    {scan.domain}
                  </span>
                </td>
                <td className="px-3 py-3">
                  <span
                    title={scan.ownerEmail ?? 'Anonymous'}
                    className="block truncate text-on-surface-subtle"
                  >
                    {scan.ownerEmail ?? 'Anonymous'}
                  </span>
                </td>
                <td className="whitespace-nowrap px-3 py-3 tabular-nums text-on-surface-muted">
                  <time dateTime={scan.createdAt}>
                    {formatScanTime(scan.createdAt)}
                  </time>
                </td>
                <td className="px-3 py-3 text-right">
                  <ScanScore scan={scan} />
                </td>
                <td className="px-5 py-3 text-right">
                  <StatusBadge status={scan.status} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile: one stacked card per scan so nothing is squeezed or clipped. */}
      <ul
        aria-label="Most recent domain scans"
        className="divide-y divide-outline-subtle md:hidden"
      >
        {scans.map((scan) => (
          <li key={scan.scanId} className="space-y-1.5 px-4 py-3 text-[13px]">
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 break-all font-mono font-semibold text-on-surface">
                {scan.domain}
              </p>
              <StatusBadge status={scan.status} className="shrink-0" />
            </div>
            <p className="break-all text-[12px] text-on-surface-subtle">
              {scan.ownerEmail ?? 'Anonymous'}
            </p>
            <div className="flex items-center justify-between gap-3 text-[12px] text-on-surface-muted">
              <time dateTime={scan.createdAt}>
                {formatScanTime(scan.createdAt)}
              </time>
              <ScanScore scan={scan} />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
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
  let content: React.ReactNode;
  if (isLoading) {
    content = (
      <p className="px-5 py-6 text-[13px] text-on-surface-muted">
        Loading recent scans...
      </p>
    );
  } else if (error) {
    content = (
      <p role="alert" className="px-5 py-6 text-[13px] text-error">
        {error instanceof Error ? error.message : 'Unable to load recent scans.'}
      </p>
    );
  } else if (scans.length === 0) {
    content = (
      <p className="px-5 py-6 text-[13px] text-on-surface-muted">
        No scans recorded yet.
      </p>
    );
  } else {
    content = <RecentScansTable scans={scans} />;
  }

  return (
    <Card className="overflow-hidden p-0">
      <div className="flex items-center justify-between gap-3 border-b border-outline-subtle px-4 py-3.5 sm:px-5">
        <h2 className="text-[15px] font-semibold text-on-surface">
          Latest Domain Scans
        </h2>
        <Link
          href="/admin/scans"
          className="shrink-0 text-[12px] font-medium text-primary hover:underline"
        >
          All Scans →
        </Link>
      </div>
      {content}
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
  let content: React.ReactNode;
  if (isLoading) {
    content = (
      <p className="px-5 py-6 text-[13px] text-on-surface-muted">
        Loading audit events...
      </p>
    );
  } else if (error) {
    content = (
      <p role="alert" className="px-5 py-6 text-[13px] text-error">
        {error instanceof Error ? error.message : 'Unable to load audit events.'}
      </p>
    );
  } else if (events.length === 0) {
    content = (
      <p className="px-5 py-6 text-[13px] text-on-surface-muted">
        No audit events recorded yet.
      </p>
    );
  } else {
    content = events.map((event) => (
      <div
        key={event.id}
        className="flex items-center justify-between gap-3 px-5 py-3 text-[13px]"
      >
        <div className="min-w-0">
          <p className="truncate font-mono text-[12px] font-semibold text-on-surface">
            {event.action}
          </p>
          <p className="truncate text-[12px] text-on-surface-muted">
            {event.actorEmail ?? 'System'} · {event.entityType}
          </p>
        </div>
        <span className="shrink-0 text-[12px] tabular-nums text-on-surface-muted">
          {new Date(event.createdAt).toLocaleString()}
        </span>
      </div>
    ));
  }

  return (
    <Card className="p-0 overflow-hidden">
      <div className="flex items-center justify-between border-b border-outline-subtle px-5 py-3.5">
        <h2 className="text-[15px] font-semibold text-on-surface">
          Latest Audit Events
        </h2>
        <Link
          href="/admin/audit-logs"
          className="text-[12px] font-medium text-primary hover:underline"
        >
          View all →
        </Link>
      </div>
      <div className="divide-y divide-outline-subtle">{content}</div>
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
  const recentScans = recentScansQuery.data?.items ?? [];
  const recentAudit = recentAuditQuery.data?.items ?? [];

  return (
    <>
      {overviewQuery.error && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] font-medium text-on-error-container"
        >
          {overviewQuery.error instanceof Error
            ? overviewQuery.error.message
            : 'Unable to load platform overview metrics.'}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-[13px] text-on-surface-muted">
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
              className={`cursor-pointer rounded-full px-3 py-1 text-[12px] font-semibold transition-colors ${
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
            <span className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
              Total Users
            </span>
            <span className="text-[11px] text-on-surface-muted">
              +{ov?.windowNewUsers ?? 0} ({windowRange})
            </span>
          </div>
          <span className="font-display text-[32px] font-bold leading-10 tabular-nums text-on-surface">
            {overviewQuery.isLoading ? '...' : (ov?.totalUsers ?? '—')}
          </span>
          <Link
            href="/admin/users"
            className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline"
          >
            <span>Manage users &amp; roles</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </Card>

        <Card className="flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
              Active Monitors
            </span>
            <span className="text-[11px] text-on-surface-muted">All-time</span>
          </div>
          <span className="font-display text-[32px] font-bold leading-10 tabular-nums text-on-surface">
            {overviewQuery.isLoading ? '...' : (ov?.activeMonitors ?? '—')}
          </span>
          <Link
            href="/admin/monitoring"
            className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline"
          >
            <span>View monitoring</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </Card>

        <Card className="flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
              Scans ({windowRange})
            </span>
            <span className="text-[11px] text-error">
              {ov?.windowFailedScans ?? 0} failed
            </span>
          </div>
          <span className="font-display text-[32px] font-bold leading-10 tabular-nums text-on-surface">
            {overviewQuery.isLoading ? '...' : (ov?.windowScans ?? ov?.totalScans ?? '—')}
          </span>
          <Link
            href="/admin/scans"
            className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline"
          >
            <span>All {ov?.totalScans ?? 0} platform scans</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </Card>

        <Card className="flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
              Verified Domains
            </span>
            <span className="text-[11px] text-on-surface-muted">Active</span>
          </div>
          <span className="font-display text-[32px] font-bold leading-10 tabular-nums text-on-surface">
            {overviewQuery.isLoading ? '...' : (ov?.verifiedDomains ?? '—')}
          </span>
          <Link
            href="/admin/monitoring"
            className="text-[13px] tabular-nums text-primary hover:underline"
          >
            {ov?.totalDomains ?? 0} total · {ov?.activeMonitors ?? 0} monitors ·{' '}
            {ov?.pendingAlerts ?? 0} alerts →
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
