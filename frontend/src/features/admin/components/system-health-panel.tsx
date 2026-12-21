'use client';

import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { useQuery } from '@tanstack/react-query';
import { Alert } from '@/components/ui/alert';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DateCell } from '@/components/ui/table-cells';
import { apiRequest } from '@/lib/api/client';
import { SkeletonRows } from '@/components/ui/skeleton';

interface SystemHealth {
  status: 'OK' | 'WARNING' | 'DEGRADED';
  problems: string[];
  redis: { connected: boolean; latencyMs: number | null };
  workers: {
    alive: number;
    total: number;
    items: Array<{
      id: string;
      hostname: string | null;
      pid: number | null;
      ageSeconds: number | null;
      uptimeSeconds: number | null;
      version: string | null;
      alive: boolean;
    }>;
  };
  schedulers: Array<{
    queueName: string;
    id: string;
    name: string;
    everyMs: number | null;
    pattern: string | null;
    nextRunAt: string | null;
  }>;
  email: { provider: string; configured: boolean; detail: string };
}

interface QueuePerformance {
  scans24h: {
    avgDurationSeconds: number | null;
    p95DurationSeconds: number | null;
    byStatus: Record<string, number>;
  };
}

const STATUS_BADGE_MAP: Record<SystemHealth['status'], string> = {
  OK: 'PASS',
  WARNING: 'WARN',
  DEGRADED: 'FAILED',
};

function formatUptime(seconds: number | null): string {
  if (seconds === null) return '—';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

/** Worker heartbeat, schedulers, Redis and email provider status. */
function formatEvery(ms: number | null): string {
  if (!ms) return '—';
  const sec = Math.round(ms / 1000);
  if (sec % 86400 === 0) return `Every ${sec / 86400} d`;
  if (sec % 3600 === 0) return `Every ${sec / 3600} h`;
  if (sec % 60 === 0) return `Every ${sec / 60} min`;
  return `Every ${sec} s`;
}

const SCHEDULER_COLUMNS: DataTableColumn<SystemHealth['schedulers'][number]>[] = [
  { id: 'job', header: 'Job', primary: true, sortable: true, sortValue: (r) => r.name, className: 'break-all font-mono text-caption font-semibold text-on-surface', cell: (r) => r.name },
  { id: 'queue', header: 'Queue', sortable: true, sortValue: (r) => r.queueName, className: 'text-on-surface', cell: (r) => r.queueName },
  { id: 'runs', header: 'Runs', className: 'text-on-surface-muted', cell: (r) => r.pattern ?? formatEvery(r.everyMs) },
  {
    id: 'next',
    header: 'Next run',
    align: 'right',
    sortable: true,
    sortValue: (r) => (r.nextRunAt ? new Date(r.nextRunAt).getTime() : null),
    cell: (r) => <DateCell value={r.nextRunAt} fallback="Unknown" />,
  },
];

export function SystemHealthPanel({ autoRefresh }: Readonly<{ autoRefresh: boolean }>) {
  const healthQuery = useQuery({
    queryKey: ['admin-system-health'],
    queryFn: () => apiRequest<SystemHealth>('/admin/system/health'),
    refetchInterval: autoRefresh ? 15_000 : false,
  });
  const perfQuery = useQuery({
    queryKey: ['admin-queue-performance'],
    queryFn: () => apiRequest<QueuePerformance>('/admin/system/queue-performance'),
    refetchInterval: autoRefresh ? 15_000 : false,
  });

  if (healthQuery.isError) {
    return (
      <Alert
        variant="error"
        action={
          <Button size="sm" variant="secondary" onClick={() => void healthQuery.refetch()}>
            Retry
          </Button>
        }
      >
        {healthQuery.error instanceof Error
          ? healthQuery.error.message
          : 'Unable to load system health.'}
      </Alert>
    );
  }
  const h = healthQuery.data;
  if (!h) {
    return (
      <Card>
        <SkeletonRows rows={3} label="Loading system health" />
      </Card>
    );
  }
  const perf = perfQuery.data?.scans24h;

  let scansMetric: React.ReactNode;
  if (perfQuery.isError) {
    scansMetric = (
      <p className="mt-1 text-body-sm font-medium text-error">
        Failed to load
      </p>
    );
  } else if (perfQuery.isLoading) {
    scansMetric = (
      <p className="mt-1 text-body-sm text-on-surface-muted">Loading…</p>
    );
  } else {
    scansMetric = (
      <p className="mt-1 text-body font-medium tabular-nums text-on-surface">
        {perf?.avgDurationSeconds ?? '—'}s / {perf?.p95DurationSeconds ?? '—'}s
      </p>
    );
  }

  return (
    <div className="space-y-4" data-testid="system-health-panel">
      <Card className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-h3 font-semibold text-on-surface">System status</h2>
          <span className="inline-flex items-center gap-2">
            <StatusBadge status={STATUS_BADGE_MAP[h.status]} />
            <span className="font-mono text-caption font-semibold text-on-surface-muted">
              {h.status}
            </span>
          </span>
        </div>
        {h.problems.length > 0 && (
          <ul className="list-disc space-y-1 pl-5 text-body-sm text-error">
            {h.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        {perfQuery.isError && (
          <Alert
            variant="error"
            title="Queue performance data failed to load"
            action={
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void perfQuery.refetch()}
              >
                Retry
              </Button>
            }
          >
            {perfQuery.error instanceof Error
              ? perfQuery.error.message
              : 'Unable to load 24h scan duration metrics.'}
          </Alert>
        )}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div>
            <p className="text-caption font-semibold uppercase text-on-surface-muted">Redis</p>
            <p className="mt-1 text-body font-medium text-on-surface">
              {h.redis.connected ? `Connected (${h.redis.latencyMs ?? '?'} ms)` : 'Unreachable'}
            </p>
          </div>
          <div>
            <p className="text-caption font-semibold uppercase text-on-surface-muted">Workers</p>
            <p className="mt-1 text-body font-medium text-on-surface">
              {h.workers.alive} alive / {h.workers.total} seen
            </p>
          </div>
          <div>
            <p className="text-caption font-semibold uppercase text-on-surface-muted">
              Email provider
            </p>
            <p className="mt-1 text-body font-medium text-on-surface">
              {h.email.provider} · {h.email.configured ? 'configured' : 'NOT configured'}
            </p>
          </div>
          <div>
            <p className="text-caption font-semibold uppercase text-on-surface-muted">
              Scans 24h (avg / p95)
            </p>
            {scansMetric}
          </div>
        </div>
        <p className="text-caption text-on-surface-muted">{h.email.detail}</p>
      </Card>

      <Card className="space-y-2">
        <h2 className="text-body font-semibold text-on-surface">Worker heartbeat</h2>
        {h.workers.items.length === 0 ? (
          <p className="text-body-sm text-error">No worker heartbeat found in Redis.</p>
        ) : (
          <ul className="divide-y divide-outline-subtle text-caption">
            {h.workers.items.map((w) => (
              <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="font-mono text-on-surface">
                  {w.hostname ?? w.id} (pid {w.pid ?? '?'})
                </span>
                <span className="text-on-surface-muted">
                  last beat {w.ageSeconds ?? '?'}s ago · up {formatUptime(w.uptimeSeconds)}
                </span>
                <span className={w.alive ? 'font-semibold text-pass' : 'font-semibold text-error'}>
                  {w.alive ? 'ALIVE' : 'STALE'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="space-y-2">
        <h2 className="text-body font-semibold text-on-surface">Schedulers</h2>
        {h.schedulers.length === 0 ? (
          <p className="text-body-sm text-on-surface-muted">No recurring schedulers registered.</p>
        ) : (
          <div className="overflow-hidden rounded-lg border border-outline-subtle">
            <DataTable
              caption="Recurring job schedulers"
              columns={SCHEDULER_COLUMNS}
              rows={h.schedulers}
              getRowKey={(s) => `${s.queueName}-${s.id}`}
            />
          </div>
        )}
      </Card>
    </div>
  );
}
