'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Send,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { apiRequest } from '@/lib/api/client';
import { SystemHealthPanel } from '@/features/admin/components/system-health-panel';

interface AllQueuesHealthSnapshot {
  redisConnected: boolean;
  queues: Array<{
    queueName: string;
    counts: Record<string, number>;
    recentFailedJobs: Array<{
      id?: string;
      queueName?: string;
      name: string;
      failedReason: string;
      attemptsMade: number;
      timestamp: number;
    }>;
  }>;
}

function AdminSystemContent() {
  const queryClient = useQueryClient();
  const [pingMsg, setPingMsg] = useState<string | null>(null);
  const [pingErr, setPingErr] = useState<string | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [retryMsg, setRetryMsg] = useState<string | null>(null);

  const retryJobMutation = useMutation({
    mutationFn: ({ queueName, jobId }: { queueName: string; jobId: string }) =>
      apiRequest(
        `/admin/system/queues/${encodeURIComponent(queueName)}/jobs/${encodeURIComponent(jobId)}/retry`,
        { method: 'POST' },
      ),
    onSuccess: () => {
      setRetryMsg('Job re-queued.');
      void queryClient.invalidateQueries({ queryKey: ['admin-queue-health'] });
    },
    onError: (err: unknown) =>
      setRetryMsg(err instanceof Error ? err.message : 'Unable to retry job.'),
  });

  useEffect(() => {
    if (!pingMsg) return;
    const timer = setTimeout(() => setPingMsg(null), 5000);
    return () => clearTimeout(timer);
  }, [pingMsg]);

  const healthQuery = useQuery({
    queryKey: ['admin-queue-health'],
    queryFn: () =>
      apiRequest<AllQueuesHealthSnapshot>('/admin/system/queues'),
    refetchInterval: autoRefresh ? 15_000 : false,
  });

  const outcomesQuery = useQuery({
    queryKey: ['admin-system-outcomes'],
    queryFn: () =>
      apiRequest<{
        windowScans: number;
        windowFailedScans: number;
        activeMonitors: number;
        pendingAlerts: number;
        lastMonitoringRunAt: string | null;
      }>('/admin/overview?window=24h'),
    refetchInterval: autoRefresh ? 15_000 : false,
  });

  const pingMutation = useMutation({
    mutationFn: () =>
      apiRequest<Record<string, unknown>>('/diagnostics/ping', {
        method: 'POST',
        body: { message: 'admin-console-health-ping' },
      }),
    onMutate: () => {
      setPingErr(null);
      setPingMsg(null);
    },
    onSuccess: (res) => {
      setPingErr(null);
      setPingMsg(`Diagnostics job queued: ${JSON.stringify(res)}`);
      void queryClient.invalidateQueries({ queryKey: ['admin-queue-health'] });
    },
    onError: (err: unknown) => {
      setPingMsg(null);
      setPingErr(
        err instanceof Error ? err.message : 'Unable to enqueue ping job.',
      );
    },
  });

  const allFailedJobs =
    healthQuery.data?.queues.flatMap((q) => q.recentFailedJobs) ?? [];

  let healthSection: React.ReactNode = null;
  if (healthQuery.isLoading) {
    healthSection = (
      <Card>
        <p className="text-[13px] text-on-surface-muted">
          Loading queue health...
        </p>
      </Card>
    );
  } else if (healthQuery.error) {
    healthSection = (
      <Card>
        <p className="text-[13px] text-error">
          {healthQuery.error instanceof Error
            ? healthQuery.error.message
            : 'Unable to load queue health.'}
        </p>
      </Card>
    );
  } else if (healthQuery.data) {
    healthSection = (
      <>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {healthQuery.data.queues.map((q) => (
            <Card key={q.queueName} className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-mono text-[15px] font-semibold text-on-surface">
                  {q.queueName}
                </h2>
                <span className="text-[12px] text-on-surface-muted">
                  {q.counts.failed ?? '—'} failed
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                {Object.entries(q.counts).map(([key, value]) => (
                  <div
                    key={key}
                    className="rounded-lg border border-outline-subtle bg-surface-subtle p-2.5 text-center"
                  >
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-on-surface-muted">
                      {key}
                    </p>
                    <p className="mt-0.5 font-display text-[18px] font-bold tabular-nums text-on-surface">
                      {value}
                    </p>
                  </div>
                ))}
              </div>
            </Card>
          ))}
        </div>

        <Card className="space-y-3">
          <h2 className="text-[16px] font-semibold text-on-surface">
            Recent Failed Jobs ({allFailedJobs.length})
          </h2>
          {allFailedJobs.length === 0 ? (
            <p className="text-[13px] text-on-surface-muted">
              No recent failed jobs across any queue.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-outline-subtle">
              <table className="responsive-table w-full table-fixed border-collapse text-left text-[12px]">
                <colgroup>
                  <col className="w-[12%]" />
                  <col className="w-[18%]" />
                  <col className="w-[8%]" />
                  <col />
                  <col className="w-[130px]" />
                  <col className="w-[90px]" />
                </colgroup>
                <thead>
                  <tr className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
                    <th scope="col" className="px-4 py-2.5">
                      Queue
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      Job
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      Attempts
                    </th>
                    <th scope="col" className="px-4 py-2.5">
                      Reason
                    </th>
                    <th scope="col" className="px-4 py-2.5 text-right">
                      Time
                    </th>
                    <th scope="col" className="px-4 py-2.5 text-right">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-subtle">
                  {allFailedJobs.map((job, idx) => (
                    <tr key={job.id ?? `${job.name}-${idx}`}>
                      <td className="px-4 py-3 align-top font-mono text-on-surface-muted">
                        {job.queueName ?? '—'}
                      </td>
                      <td className="px-4 py-3 align-top font-mono text-on-surface">
                        {job.name}
                      </td>
                      <td className="px-4 py-3 align-top font-mono tabular-nums text-on-surface">
                        {job.attemptsMade}
                      </td>
                      <td className="px-4 py-3 align-top text-error">
                        {/* Errors can be long multi-line stack text: collapse and clamp, full text on hover. */}
                        <span
                          className="line-clamp-3 break-words"
                          title={job.failedReason}
                        >
                          {job.failedReason.replace(/\s+/g, ' ').trim()}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right align-top tabular-nums text-on-surface-muted">
                        <time dateTime={new Date(job.timestamp).toISOString()}>
                          <span className="block whitespace-nowrap">
                            {new Date(job.timestamp).toLocaleDateString()}
                          </span>
                          <span className="block whitespace-nowrap">
                            {new Date(job.timestamp).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </time>
                      </td>
                      <td className="px-4 py-3 text-right align-top">
                        {job.id && job.queueName && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={retryJobMutation.isPending}
                            onClick={() =>
                              retryJobMutation.mutate({
                                queueName: job.queueName as string,
                                jobId: job.id as string,
                              })
                            }
                          >
                            Retry
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div>
            <button
              type="button"
              aria-expanded={showRawJson}
              onClick={() => setShowRawJson((prev) => !prev)}
              className="inline-flex items-center gap-1 text-[12px] font-medium text-primary hover:underline"
            >
              <span>{showRawJson ? 'Hide raw JSON' : 'Show raw JSON'}</span>
              {showRawJson ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            {showRawJson && (
              <pre className="mt-2 overflow-x-auto rounded-lg border border-outline-subtle bg-surface-subtle p-4 font-mono text-[12px] text-on-surface">
                {JSON.stringify(healthQuery.data, null, 2)}
              </pre>
            )}
          </div>
        </Card>
      </>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-on-surface-subtle">
          <Activity className="h-4 w-4 text-primary" aria-hidden="true" />
          <span className="text-[14px]">
            Inspect live BullMQ worker queue counts across all platform queues.
            {healthQuery.dataUpdatedAt > 0 && (
              <span className="ml-2 text-[12px] text-on-surface-muted">
                Last updated:{' '}
                {new Date(healthQuery.dataUpdatedAt).toLocaleTimeString()}
              </span>
            )}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {healthQuery.data && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-semibold ${
                healthQuery.data.redisConnected
                  ? 'bg-pass-container text-on-pass-container'
                  : 'bg-error-container text-on-error-container'
              }`}
            >
              {healthQuery.data.redisConnected ? (
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>
                Redis{' '}
                {healthQuery.data.redisConnected
                  ? 'Connected'
                  : 'Disconnected'}
              </span>
            </span>
          )}
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-on-surface-subtle">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="rounded border-outline"
            />
            <span>Auto-refresh (15s)</span>
          </label>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              void healthQuery.refetch();
              void outcomesQuery.refetch();
            }}
            disabled={healthQuery.isFetching}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </Button>
          <Button
            size="sm"
            onClick={() => pingMutation.mutate()}
            disabled={pingMutation.isPending}
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {pingMutation.isPending ? 'Sending...' : 'Send Worker Ping'}
            </span>
          </Button>
        </div>
      </div>

      {pingErr && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] font-medium text-on-error-container"
        >
          {pingErr}
        </div>
      )}
      {pingMsg && (
        <div className="rounded-lg border border-pass/30 bg-pass-container p-3 font-mono text-[12px] text-on-pass-container">
          {pingMsg}
        </div>
      )}

      {outcomesQuery.data && (
        <Card className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
              24h Scans
            </p>
            <p className="mt-1 font-mono text-[18px] font-bold text-on-surface">
              {outcomesQuery.data.windowScans}
            </p>
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
              24h Failed Scans
            </p>
            <p className="mt-1 font-mono text-[18px] font-bold text-error">
              {outcomesQuery.data.windowFailedScans}
            </p>
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
              Active Monitors
            </p>
            <p className="mt-1 font-mono text-[18px] font-bold text-on-surface">
              {outcomesQuery.data.activeMonitors} ({outcomesQuery.data.pendingAlerts} alerts)
            </p>
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
              Last Monitoring Run
            </p>
            <p className="mt-1 text-[13px] font-medium text-on-surface">
              {outcomesQuery.data.lastMonitoringRunAt
                ? new Date(outcomesQuery.data.lastMonitoringRunAt).toLocaleString()
                : 'No scheduled runs yet'}
            </p>
          </div>
        </Card>
      )}

      <SystemHealthPanel autoRefresh={autoRefresh} />

      {retryMsg && (
        <p role="status" className="text-[13px] text-on-surface">
          {retryMsg}
        </p>
      )}

      {healthSection}
    </>
  );
}

export default function AdminSystemPage() {
  return (
    <AdminSystemContent />
  );
}
