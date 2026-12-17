'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Send,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { apiRequest } from '@/lib/api/client';
import { SystemHealthPanel } from '@/features/admin/components/system-health-panel';
import { SkeletonRows } from '@/components/ui/skeleton';

interface FailedJob {
  id?: string;
  queueName?: string;
  name: string;
  failedReason: string;
  attemptsMade: number;
  timestamp: number;
}

interface AllQueuesHealthSnapshot {
  redisConnected: boolean;
  queues: Array<{
    queueName: string;
    counts: Record<string, number>;
    recentFailedJobs: FailedJob[];
  }>;
}

function AdminSystemContent() {
  const queryClient = useQueryClient();
  const [pingMsg, setPingMsg] = useState<string | null>(null);
  const [pingErr, setPingErr] = useState<string | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [retryMsg, setRetryMsg] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const retryJobMutation = useMutation({
    mutationFn: ({ queueName, jobId }: { queueName: string; jobId: string }) =>
      apiRequest(
        `/admin/system/queues/${encodeURIComponent(queueName)}/jobs/${encodeURIComponent(jobId)}/retry`,
        { method: 'POST' },
      ),
    onMutate: () => setRetryMsg(null),
    onSuccess: () => {
      setRetryMsg({ kind: 'success', text: 'Job re-queued.' });
      void queryClient.invalidateQueries({ queryKey: ['admin-queue-health'] });
    },
    onError: (err: unknown) =>
      setRetryMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to retry job.',
      }),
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

  const failedJobColumns: DataTableColumn<FailedJob>[] = [
    {
      id: 'queue',
      header: 'Queue',
      className: 'align-top font-mono text-caption text-on-surface-muted xl:whitespace-nowrap',
      cell: (job) => job.queueName ?? '—',
    },
    {
      id: 'job',
      header: 'Job',
      primary: true,
      className: 'align-top font-mono text-caption font-medium text-on-surface xl:whitespace-nowrap',
      cell: (job) => job.name,
    },
    {
      id: 'attempts',
      header: 'Attempts',
      className: 'align-top font-mono text-caption tabular-nums text-on-surface xl:whitespace-nowrap',
      cell: (job) => job.attemptsMade,
    },
    {
      id: 'reason',
      header: 'Reason',
      block: true,
      className: 'min-w-[16rem] max-w-md align-top text-caption text-error',
      cell: (job) => (
        // Errors can be long multi-line stack text or unbroken IDs: clamp and allow breaking anywhere.
        <span
          className="line-clamp-3 break-words [overflow-wrap:anywhere]"
          title={job.failedReason}
        >
          {job.failedReason.replace(/\s+/g, ' ').trim()}
        </span>
      ),
    },
    {
      id: 'time',
      header: 'Time',
      align: 'right',
      className: 'align-top text-caption tabular-nums text-on-surface-muted xl:whitespace-nowrap',
      cell: (job) => (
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
      ),
    },
    {
      id: 'action',
      header: 'Action',
      align: 'right',
      emptyText: null,
      className: 'align-top xl:whitespace-nowrap',
      cell: (job) =>
        job.id && job.queueName ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={
              retryJobMutation.isPending &&
              retryJobMutation.variables?.jobId === job.id &&
              retryJobMutation.variables?.queueName === job.queueName
            }
            onClick={() =>
              retryJobMutation.mutate({
                queueName: job.queueName as string,
                jobId: job.id as string,
              })
            }
          >
            {retryJobMutation.isPending &&
            retryJobMutation.variables?.jobId === job.id
              ? 'Retrying…'
              : 'Retry'}
          </Button>
        ) : null,
    },
  ];

  let healthSection: React.ReactNode = null;
  if (healthQuery.isLoading) {
    healthSection = (
      <Card>
        <SkeletonRows rows={3} label="Loading queue health" />
      </Card>
    );
  } else if (healthQuery.error) {
    healthSection = (
      <Card>
        <p className="text-body-sm text-error">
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
                <h2 className="font-mono text-body font-semibold text-on-surface">
                  {q.queueName}
                </h2>
                <span className="text-caption text-on-surface-muted">
                  {q.counts.failed ?? '—'} failed
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                {Object.entries(q.counts).map(([key, value]) => (
                  <div
                    key={key}
                    className="rounded-lg border border-outline-subtle bg-surface-subtle p-2.5 text-center"
                  >
                    <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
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
          <h2 className="text-h3 font-semibold text-on-surface">
            Recent Failed Jobs ({allFailedJobs.length})
          </h2>
          <div className="overflow-hidden rounded-lg border border-outline-subtle">
            <DataTable
              caption="Recent failed jobs"
              columns={failedJobColumns}
              rows={allFailedJobs}
              getRowKey={(job) =>
                `${job.queueName ?? ''}-${job.id ?? job.name}-${job.timestamp}`
              }
              emptyTitle="No recent failed jobs across any queue"
            />
          </div>

          <div>
            <button
              type="button"
              aria-expanded={showRawJson}
              onClick={() => setShowRawJson((prev) => !prev)}
              className="inline-flex items-center gap-1 text-caption font-medium text-primary hover:underline"
            >
              <span>{showRawJson ? 'Hide raw JSON' : 'Show raw JSON'}</span>
              {showRawJson ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            {showRawJson && (
              <pre className="mt-2 overflow-x-auto rounded-lg border border-outline-subtle bg-surface-subtle p-4 font-mono text-caption text-on-surface">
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
          <span className="text-body">
            Inspect live BullMQ worker queue counts across all platform queues.
            {healthQuery.dataUpdatedAt > 0 && (
              <span className="ml-2 text-caption text-on-surface-muted">
                Last updated:{' '}
                {new Date(healthQuery.dataUpdatedAt).toLocaleTimeString()}
              </span>
            )}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-caption text-on-surface-subtle">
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
          className="rounded-lg border border-error/30 bg-error-container p-3 text-body-sm font-medium text-on-error-container"
        >
          {pingErr}
        </div>
      )}
      {pingMsg && (
        <div className="rounded-lg border border-pass/30 bg-pass-container p-3 font-mono text-caption text-on-pass-container">
          {pingMsg}
        </div>
      )}

      {outcomesQuery.isLoading && (
        <Card className="p-4">
          <SkeletonRows rows={1} label="Loading 24h outcomes" />
        </Card>
      )}
      {outcomesQuery.isError && !outcomesQuery.data && (
        <Alert variant="error">
          24h outcome figures could not be loaded.{' '}
          <Button size="sm" variant="secondary" onClick={() => void outcomesQuery.refetch()}>
            Retry
          </Button>
        </Alert>
      )}
      {outcomesQuery.data && (
        <Card className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-4">
          <div>
            <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
              24h Scans
            </p>
            <p className="mt-1 font-mono text-[18px] font-bold text-on-surface">
              {outcomesQuery.data.windowScans}
            </p>
          </div>
          <div>
            <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
              24h Failed Scans
            </p>
            <p className="mt-1 font-mono text-[18px] font-bold text-error">
              {outcomesQuery.data.windowFailedScans}
            </p>
          </div>
          <div>
            <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
              Active Monitors
            </p>
            <p className="mt-1 font-mono text-[18px] font-bold text-on-surface">
              {outcomesQuery.data.activeMonitors} ({outcomesQuery.data.pendingAlerts} alerts)
            </p>
          </div>
          <div>
            <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
              Last Monitoring Run
            </p>
            <p className="mt-1 text-body-sm font-medium text-on-surface">
              {outcomesQuery.data.lastMonitoringRunAt
                ? new Date(outcomesQuery.data.lastMonitoringRunAt).toLocaleString()
                : 'No scheduled runs yet'}
            </p>
          </div>
        </Card>
      )}

      <SystemHealthPanel autoRefresh={autoRefresh} />

      {retryMsg && (
        <Alert variant={retryMsg.kind === 'error' ? 'error' : 'success'}>
          {retryMsg.text}
        </Alert>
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
