'use client';

import { useQuery } from '@tanstack/react-query';
import { RefreshCw, Search } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { ClearFiltersButton } from '@/components/ui/clear-filters-button';
import { Pagination } from '@/components/ui/pagination';
import { DateCell } from '@/components/ui/table-cells';
import { apiRequest } from '@/lib/api/client';
import { Input } from '@/components/ui/field';
import { useDebouncedValue } from '@/lib/hooks/use-debounced-value';

interface MonitoringResponse {
  summary: {
    totalMonitors: number;
    activeMonitors: number;
    failingMonitors: number;
    pendingAlerts: number;
    failedAlerts: number;
  };
  items: Array<{
    id: string;
    domain: string;
    ownerEmail: string;
    active: boolean;
    status: string;
    currentScore: number | null;
    currentGrade: string | null;
    lastState: string;
    intervalHours: number;
    consecutiveFailures: number;
    lastScannedAt: string | null;
    nextScanAt: string | null;
    suspendedReason: string | null;
  }>;
  recentAlerts: Array<{
    id: string;
    title: string;
    severity: string;
    status: string;
    lifecycleStatus: string;
    category: string;
    ownerEmail: string | null;
    createdAt: string;
  }>;
  total: number;
  page: number;
  limit: number;
}

type MonitorRow = MonitoringResponse['items'][number];

/** Monitoring on/off. This is a configuration state, not a security check result, so it must not use PASS/FAIL styling. */
function MonitorActiveBadge({ active }: Readonly<{ active: boolean }>) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-caption font-semibold uppercase tracking-[0.3px] ${
        active ? 'bg-primary-container text-on-primary-container' : 'bg-surface-muted text-on-surface-muted'
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-primary' : 'bg-on-surface-muted'}`} aria-hidden="true" />
      {active ? 'Active' : 'Inactive'}
    </span>
  );
}

const monitorColumns: DataTableColumn<MonitorRow>[] = [
  {
    id: 'domain',
    header: 'Domain',
    primary: true,
    cell: (m) => (
      <div>
        <p className="break-all font-mono font-semibold text-on-surface">{m.domain}</p>
        <p className="text-caption font-normal text-on-surface-muted">
          Every {m.intervalHours}h · Score: {m.currentScore ?? '—'} ({m.currentGrade ?? '—'})
        </p>
      </div>
    ),
  },
  {
    id: 'owner',
    header: 'Owner',
    className: 'break-all text-on-surface-subtle',
    cell: (m) => m.ownerEmail,
  },
  {
    id: 'status',
    header: 'Status / State',
    cell: (m) => (
      <div className="flex flex-wrap items-center gap-2">
        <MonitorActiveBadge active={m.active} />
        <span className="font-mono text-caption text-on-surface-muted">{m.lastState}</span>
        {m.status && m.status.toUpperCase() !== 'ACTIVE' && <StatusBadge status={m.status} />}
        {m.suspendedReason && (
          <p className="w-full text-caption text-on-warn-container">Suspended: {m.suspendedReason}</p>
        )}
      </div>
    ),
  },
  {
    id: 'failures',
    header: 'Failures',
    align: 'right',
    className: 'font-mono tabular-nums',
    cell: (m) => (
      <span className={m.consecutiveFailures > 0 ? 'font-bold text-error' : 'text-on-surface-muted'}>
        {m.consecutiveFailures}
      </span>
    ),
  },
  {
    id: 'lastRun',
    header: 'Last Run',
    align: 'right',
    cell: (m) => <DateCell value={m.lastScannedAt} fallback="Never" />,
  },
  {
    id: 'nextRun',
    header: 'Next Run',
    align: 'right',
    cell: (m) => <DateCell value={m.nextScanAt} />,
  },
];

function AdminMonitoringContent() {
  const [search, setSearch] = useState('');
  const [failingOnly, setFailingOnly] = useState(false);
  const [page, setPage] = useState(1);
  const debouncedSearch = useDebouncedValue(search, 300);

  const monitoringQuery = useQuery({
    queryKey: ['admin-monitoring', debouncedSearch, failingOnly, page],
    queryFn: () => {
      const params = new URLSearchParams({
        page: String(page),
        limit: '20',
      });
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
      if (failingOnly) params.set('failingOnly', 'true');
      return apiRequest<MonitoringResponse>(
        `/admin/monitoring?${params.toString()}`,
      );
    },
  });

  const data = monitoringQuery.data;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-body-sm text-on-surface-muted">
          Read-only monitoring schedules, consecutive check failures, and
          pending/failed alert deliveries.
          {monitoringQuery.dataUpdatedAt > 0 && (
            <span className="ml-2 text-caption">
              As of {new Date(monitoringQuery.dataUpdatedAt).toLocaleTimeString()}
            </span>
          )}
        </p>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void monitoringQuery.refetch()}
          disabled={monitoringQuery.isFetching}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

      {monitoringQuery.error && !data && (
        <Alert variant="error">
          {monitoringQuery.error instanceof Error
            ? monitoringQuery.error.message
            : 'Unable to load monitoring operations.'}
        </Alert>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
        <Card className="p-4">
          <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
            Total Monitors
          </p>
          <p className="mt-1 font-display text-[24px] font-bold text-on-surface">
            {data?.summary.totalMonitors ?? '—'}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
            Active
          </p>
          <p className="mt-1 font-display text-[24px] font-bold text-on-pass-container">
            {data?.summary.activeMonitors ?? '—'}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
            Failing
          </p>
          <p className="mt-1 font-display text-[24px] font-bold text-error">
            {data?.summary.failingMonitors ?? '—'}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
            Pending Alerts
          </p>
          <p className="mt-1 font-display text-[24px] font-bold text-on-warn-container">
            {data?.summary.pendingAlerts ?? '—'}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
            Failed Alerts
          </p>
          <p className="mt-1 font-display text-[24px] font-bold text-error">
            {data?.summary.failedAlerts ?? '—'}
          </p>
        </Card>
      </div>

      {/* Filters */}
      <Card className="flex flex-wrap items-center justify-between gap-4 p-4">
        <div className="relative flex min-w-[220px] max-w-md flex-1 items-center">
          <Search
            className="pointer-events-none absolute left-3 h-4 w-4 text-on-surface-muted"
            aria-hidden="true"
          />
          <Input
            type="text"
            aria-label="Search monitored domains"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search monitored domain..."
            className="w-full rounded-lg border border-outline bg-surface py-2 pl-9 pr-4 text-body-sm text-on-surface"
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 text-body-sm text-on-surface-subtle">
            <input
              type="checkbox"
              checked={failingOnly}
              onChange={(e) => {
                setFailingOnly(e.target.checked);
                setPage(1);
              }}
              className="rounded border-outline"
            />
            <span>Show failing monitors only</span>
          </label>
          {(search || failingOnly) && (
            <ClearFiltersButton
              onClick={() => {
                setSearch('');
                setFailingOnly(false);
                setPage(1);
              }}
            />
          )}
        </div>
      </Card>

      {/* Monitored Domains Table */}
      <Card className="overflow-hidden" padding="none">
        <DataTable
          caption="Monitored domains"
          columns={monitorColumns}
          rows={data?.items ?? []}
          getRowKey={(m) => m.id}
          isLoading={monitoringQuery.isLoading}
          error={
            monitoringQuery.error
              ? monitoringQuery.error instanceof Error
                ? monitoringQuery.error.message
                : 'Unable to load monitored domains.'
              : null
          }
          onRetry={() => void monitoringQuery.refetch()}
          loadingLabel="Loading monitored domains"
          emptyTitle="No monitored domains match your filters"
          emptyDescription="Try clearing the search or the failing-only filter."
        />
        <Pagination
          page={page}
          limit={20}
          total={data?.total ?? 0}
          onPageChange={setPage}
          isLoading={monitoringQuery.isFetching}
        />
      </Card>

      {/* Pending & Failed Alerts */}
      <Card className="space-y-3">
        <h2 className="text-h3 font-semibold text-on-surface">
          Pending &amp; Failed Alerts ({data?.recentAlerts.length ?? 0})
        </h2>
        <Link href="/admin/notifications" className="text-body-sm font-medium text-primary underline-offset-2 hover:underline">
          View all notification deliveries
        </Link>
        {(data?.recentAlerts ?? []).length === 0 ? (
          <p className="text-body-sm text-on-surface-muted">
            No pending or failed alerts.
          </p>
        ) : (
          <div className="divide-y divide-outline-subtle rounded-lg border border-outline-subtle">
            {(data?.recentAlerts ?? []).map((a) => (
              <div
                key={a.id}
                className="flex flex-col justify-between gap-2 px-4 py-3 text-body-sm sm:flex-row sm:items-center"
              >
                <div className="min-w-0">
                  <Link href="/admin/notifications" className="font-semibold text-on-surface hover:underline">
                    {a.title}
                  </Link>
                  <p className="text-caption text-on-surface-muted">
                    {a.ownerEmail ?? 'System'} · {a.category} · {a.severity}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <StatusBadge status={a.status} />
                  <span className="text-caption tabular-nums text-on-surface-muted">
                    {new Date(a.createdAt).toLocaleString()}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </>
  );
}

export default function AdminMonitoringPage() {
  return (
    <AdminMonitoringContent />
  );
}
