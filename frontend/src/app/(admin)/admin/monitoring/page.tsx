'use client';

import { useQuery } from '@tanstack/react-query';
import { RefreshCw, Search } from 'lucide-react';
import { useState } from 'react';
import { AdminShell } from '@/components/layout/admin-shell';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import { apiRequest } from '@/lib/api/client';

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

function AdminMonitoringContent() {
  const [search, setSearch] = useState('');
  const [failingOnly, setFailingOnly] = useState(false);
  const [page, setPage] = useState(1);

  const monitoringQuery = useQuery({
    queryKey: ['admin-monitoring', search, failingOnly, page],
    queryFn: () => {
      const params = new URLSearchParams({
        page: String(page),
        limit: '20',
      });
      if (search.trim()) params.set('search', search.trim());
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
        <p className="text-[13px] text-on-surface-muted">
          Read-only monitoring schedules, consecutive check failures, and
          pending/failed alert deliveries.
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

      {monitoringQuery.error && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] font-medium text-on-error-container"
        >
          {monitoringQuery.error instanceof Error
            ? monitoringQuery.error.message
            : 'Unable to load monitoring operations.'}
        </div>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
        <Card className="p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
            Total Monitors
          </p>
          <p className="mt-1 font-display text-[24px] font-bold text-on-surface">
            {data?.summary.totalMonitors ?? '—'}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
            Active
          </p>
          <p className="mt-1 font-display text-[24px] font-bold text-on-pass-container">
            {data?.summary.activeMonitors ?? '—'}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
            Failing
          </p>
          <p className="mt-1 font-display text-[24px] font-bold text-error">
            {data?.summary.failingMonitors ?? '—'}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
            Pending Alerts
          </p>
          <p className="mt-1 font-display text-[24px] font-bold text-on-warn-container">
            {data?.summary.pendingAlerts ?? '—'}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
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
          <input
            type="text"
            aria-label="Search monitored domains"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search monitored domain..."
            className="w-full rounded-lg border border-outline bg-surface py-2 pl-9 pr-4 text-[13px] text-on-surface"
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 text-[13px] text-on-surface-subtle">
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
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setFailingOnly(false);
                setPage(1);
              }}
              className="rounded-lg px-3 py-1.5 text-[12px] font-semibold text-on-surface-subtle hover:bg-surface-subtle hover:text-on-surface cursor-pointer"
            >
              Clear filters
            </button>
          )}
        </div>
      </Card>

      {/* Monitored Domains Table */}
      <Card className="overflow-hidden p-0">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
                <th scope="col" className="px-6 py-3">
                  Domain
                </th>
                <th scope="col" className="px-4 py-3">
                  Owner
                </th>
                <th scope="col" className="px-4 py-3">
                  Status / State
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Failures
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Last Run
                </th>
                <th scope="col" className="px-6 py-3 text-right">
                  Next Run
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-subtle text-[13px]">
              {monitoringQuery.isLoading && (
                <tr>
                  <td
                    colSpan={6}
                    className="px-6 py-10 text-center text-on-surface-muted"
                  >
                    Loading monitored domains...
                  </td>
                </tr>
              )}
              {!monitoringQuery.isLoading && (data?.items ?? []).length === 0 && (
                <tr>
                  <td
                    colSpan={6}
                    className="px-6 py-10 text-center text-on-surface-muted"
                  >
                    No monitored domains match your filters.
                  </td>
                </tr>
              )}
              {!monitoringQuery.isLoading &&
                (data?.items ?? []).map((m) => (
                  <tr key={m.id} className="hover:bg-surface-subtle">
                    <td className="px-6 py-4">
                      <p className="font-mono font-semibold text-on-surface">
                        {m.domain}
                      </p>
                      <p className="text-[11px] text-on-surface-muted">
                        Every {m.intervalHours}h · Score:{' '}
                        {m.currentScore ?? '—'} ({m.currentGrade ?? '—'})
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-4 py-4 text-on-surface-subtle">
                      {m.ownerEmail}
                    </td>
                    <td className="whitespace-nowrap px-4 py-4">
                      <StatusBadge status={m.active ? 'PASS' : 'SKIPPED'} />
                      <span className="ml-2 font-mono text-[11px] text-on-surface-muted">
                        {m.lastState}
                      </span>
                    </td>
                    <td
                      className={`whitespace-nowrap px-4 py-4 text-right font-mono tabular-nums ${
                        m.consecutiveFailures > 0
                          ? 'font-bold text-error'
                          : 'text-on-surface-muted'
                      }`}
                    >
                      {m.consecutiveFailures}
                    </td>
                    <td className="whitespace-nowrap px-4 py-4 text-right text-[12px] tabular-nums text-on-surface-muted">
                      {m.lastScannedAt
                        ? new Date(m.lastScannedAt).toLocaleString()
                        : 'Never'}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-right text-[12px] tabular-nums text-on-surface-muted">
                      {m.nextScanAt
                        ? new Date(m.nextScanAt).toLocaleString()
                        : '—'}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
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
        <h2 className="text-[16px] font-semibold text-on-surface">
          Pending &amp; Failed Alerts ({data?.recentAlerts.length ?? 0})
        </h2>
        {(data?.recentAlerts ?? []).length === 0 ? (
          <p className="text-[13px] text-on-surface-muted">
            No pending or failed alerts.
          </p>
        ) : (
          <div className="divide-y divide-outline-subtle rounded-lg border border-outline-subtle">
            {(data?.recentAlerts ?? []).map((a) => (
              <div
                key={a.id}
                className="flex flex-col justify-between gap-2 px-4 py-3 text-[13px] sm:flex-row sm:items-center"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-on-surface">{a.title}</p>
                  <p className="text-[12px] text-on-surface-muted">
                    {a.ownerEmail ?? 'System'} · {a.category} · {a.severity}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <StatusBadge status={a.status} />
                  <span className="text-[12px] tabular-nums text-on-surface-muted">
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
    <AdminShell title="Monitoring Operations">
      {() => <AdminMonitoringContent />}
    </AdminShell>
  );
}
