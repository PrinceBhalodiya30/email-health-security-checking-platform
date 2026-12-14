'use client';

import { useQuery } from '@tanstack/react-query';
import { Card } from '@/components/ui/card';
import { apiRequest } from '@/lib/api/client';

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

const STATUS_STYLE: Record<SystemHealth['status'], string> = {
  OK: 'text-pass',
  WARNING: 'text-warn',
  DEGRADED: 'text-error',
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
      <Card>
        <p role="alert" className="text-[13px] text-error">
          {healthQuery.error instanceof Error
            ? healthQuery.error.message
            : 'Unable to load system health.'}
        </p>
      </Card>
    );
  }
  const h = healthQuery.data;
  if (!h) {
    return (
      <Card>
        <p className="text-[13px] text-on-surface-muted">Loading system health...</p>
      </Card>
    );
  }
  const perf = perfQuery.data?.scans24h;

  return (
    <div className="space-y-4" data-testid="system-health-panel">
      <Card className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[16px] font-semibold text-on-surface">System status</h2>
          <span className={`font-mono text-[14px] font-bold ${STATUS_STYLE[h.status]}`}>
            {h.status}
          </span>
        </div>
        {h.problems.length > 0 && (
          <ul className="list-disc space-y-1 pl-5 text-[13px] text-error">
            {h.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div>
            <p className="text-[11px] font-semibold uppercase text-on-surface-muted">Redis</p>
            <p className="mt-1 text-[14px] font-medium text-on-surface">
              {h.redis.connected ? `Connected (${h.redis.latencyMs ?? '?'} ms)` : 'Unreachable'}
            </p>
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase text-on-surface-muted">Workers</p>
            <p className="mt-1 text-[14px] font-medium text-on-surface">
              {h.workers.alive} alive / {h.workers.total} seen
            </p>
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
              Email provider
            </p>
            <p className="mt-1 text-[14px] font-medium text-on-surface">
              {h.email.provider} · {h.email.configured ? 'configured' : 'NOT configured'}
            </p>
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
              Scans 24h (avg / p95)
            </p>
            <p className="mt-1 text-[14px] font-medium tabular-nums text-on-surface">
              {perf?.avgDurationSeconds ?? '—'}s / {perf?.p95DurationSeconds ?? '—'}s
            </p>
          </div>
        </div>
        <p className="text-[12px] text-on-surface-muted">{h.email.detail}</p>
      </Card>

      <Card className="space-y-2">
        <h2 className="text-[14px] font-semibold text-on-surface">Worker heartbeat</h2>
        {h.workers.items.length === 0 ? (
          <p className="text-[13px] text-error">No worker heartbeat found in Redis.</p>
        ) : (
          <ul className="divide-y divide-outline-subtle text-[12px]">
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
        <h2 className="text-[14px] font-semibold text-on-surface">Schedulers</h2>
        {h.schedulers.length === 0 ? (
          <p className="text-[13px] text-on-surface-muted">No recurring schedulers registered.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="responsive-table w-full table-fixed text-left text-[13px]">
              <thead className="border-b border-outline-subtle text-[11px] font-semibold uppercase text-on-surface-muted">
                <tr>
                  <th className="w-[18%] px-3 py-2">Queue</th>
                  <th className="w-[36%] px-3 py-2">Job</th>
                  <th className="w-[16%] px-3 py-2">Runs</th>
                  <th className="w-[30%] px-3 py-2">Next run</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-subtle">
                {h.schedulers.map((s) => (
                  <tr key={`${s.queueName}-${s.id}`} className="hover:bg-surface-subtle/60">
                    <td className="px-3 py-2.5 font-medium text-on-surface">{s.queueName}</td>
                    <td className="px-3 py-2.5 font-mono text-[12px] text-on-surface">{s.name}</td>
                    <td className="px-3 py-2.5 text-on-surface-muted" data-short>
                      {s.pattern ?? formatEvery(s.everyMs)}
                    </td>
                    <td className="px-3 py-2.5 text-on-surface-muted">
                      {s.nextRunAt ? new Date(s.nextRunAt).toLocaleString() : 'unknown'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
