'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { AdminShell } from '@/components/layout/admin-shell';
import { StatusBadge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { apiRequest } from '@/lib/api/client';

type OverviewWindow = '24h' | '7d' | '30d' | 'all';

interface AdminOverview {
  totalUsers: number;
  totalOrganisations: number;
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
  organisationName: string | null;
  createdAt: string;
}

interface RecentAuditRow {
  id: string;
  action: string;
  entityType: string;
  actorEmail: string | null;
  createdAt: string;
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
    content = scans.map((scan) => (
      <div
        key={scan.scanId}
        className="flex items-center justify-between gap-3 px-5 py-3 text-[13px]"
      >
        <div className="min-w-0">
          <p className="truncate font-mono font-semibold text-on-surface">
            {scan.domain}
          </p>
          <p className="text-[12px] text-on-surface-muted">
            {scan.organisationName ?? 'Anonymous'} ·{' '}
            {new Date(scan.createdAt).toLocaleString()}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          {scan.scoreTotal !== null && (
            <span className="font-mono text-[12px] font-semibold text-on-surface">
              {scan.scoreTotal}/100 ({scan.grade ?? '—'})
            </span>
          )}
          <StatusBadge status={scan.status} />
        </div>
      </div>
    ));
  }

  return (
    <Card className="p-0 overflow-hidden">
      <div className="flex items-center justify-between border-b border-outline-subtle px-5 py-3.5">
        <h2 className="text-[15px] font-semibold text-on-surface">
          Latest Domain Scans
        </h2>
        <Link
          href="/admin/organisations?tab=scans"
          className="text-[12px] font-medium text-primary hover:underline"
        >
          View all →
        </Link>
      </div>
      <div className="divide-y divide-outline-subtle">{content}</div>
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
              Organisations
            </span>
            <span className="text-[11px] text-on-surface-muted">All-time</span>
          </div>
          <span className="font-display text-[32px] font-bold leading-10 tabular-nums text-on-surface">
            {overviewQuery.isLoading ? '...' : (ov?.totalOrganisations ?? '—')}
          </span>
          <Link
            href="/admin/organisations"
            className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline"
          >
            <span>View workspaces</span>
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
            href="/admin/organisations?tab=scans"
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
            href="/admin/organisations"
            className="text-[13px] tabular-nums text-primary hover:underline"
          >
            {ov?.totalDomains ?? 0} total · {ov?.activeMonitors ?? 0} monitors ·{' '}
            {ov?.pendingAlerts ?? 0} alerts →
          </Link>
        </Card>
      </section>

      {/* Recent Scans & Recent Audit Events */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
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
    <AdminShell title="Platform Overview">
      {() => <AdminOverviewContent />}
    </AdminShell>
  );
}
