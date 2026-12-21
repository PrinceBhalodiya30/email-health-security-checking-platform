'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { SkeletonRows } from '@/components/ui/skeleton';
import { SystemHealthPanel } from '@/features/admin/components/system-health-panel';
import { apiRequest } from '@/lib/api/client';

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

interface PingReceipt {
  jobId?: string;
  queueName?: string;
  correlationId?: string;
  queuedAt: string;
}

interface PingJobStatus {
  jobId: string;
  queueName: string;
  state:
    | 'waiting'
    | 'waiting-children'
    | 'prioritized'
    | 'active'
    | 'delayed'
    | 'completed'
    | 'failed'
    | 'unknown';
  attemptsMade: number;
  queuedAt: string;
  processedAt: string | null;
  finishedAt: string | null;
  failedReason: string | null;
}

type RetryFeedback = { kind: 'success' | 'error'; text: string };

const QUEUE_STATE_ORDER = [
  'waiting',
  'active',
  'completed',
  'delayed',
  'failed',
] as const;

const QUEUE_STATE_META: Record<
  string,
  { label: string; box: string; labelClass: string; valueClass: string }
> = {
  waiting: {
    label: 'Waiting',
    box: 'border-info/30 bg-info-container/40',
    labelClass: 'text-on-info-container',
    valueClass: 'text-on-surface',
  },
  active: {
    label: 'Active',
    box: 'border-primary/30 bg-primary-container/40',
    labelClass: 'text-on-primary-container',
    valueClass: 'text-on-surface',
  },
  completed: {
    label: 'Completed',
    box: 'border-pass/30 bg-pass-container/40',
    labelClass: 'text-on-pass-container',
    valueClass: 'text-on-surface',
  },
  delayed: {
    label: 'Delayed',
    box: 'border-warn/30 bg-warn-container/40',
    labelClass: 'text-on-warn-container',
    valueClass: 'text-on-surface',
  },
  failed: {
    label: 'Failed',
    box: 'border-outline-subtle bg-surface-subtle',
    labelClass: 'text-on-surface-muted',
    valueClass: 'text-on-surface',
  },
};

function getQueueStateStyle(state: string, count: number) {
  if (state === 'failed' && count > 0) {
    return {
      label: 'Failed',
      box: 'border-error/30 bg-error-container',
      labelClass: 'text-on-error-container',
      valueClass: 'text-error',
    };
  }
  return (
    QUEUE_STATE_META[state] ?? {
      label: state.replaceAll('_', ' '),
      box: 'border-outline-subtle bg-surface-subtle',
      labelClass: 'text-on-surface-muted',
      valueClass: 'text-on-surface',
    }
  );
}

function getOrderedCountEntries(counts: Record<string, number>) {
  const ordered: Array<[string, number]> = [];
  const seen = new Set<string>();
  for (const key of QUEUE_STATE_ORDER) {
    if (key in counts) {
      ordered.push([key, counts[key]]);
      seen.add(key);
    }
  }
  for (const [key, value] of Object.entries(counts)) {
    if (!seen.has(key)) {
      ordered.push([key, value]);
    }
  }
  return ordered;
}

function jobKey(queueName: string, jobId: string) {
  return `${queueName}:${jobId}`;
}

function FeedbackMessage({
  feedback,
  className,
}: Readonly<{ feedback: RetryFeedback; className: string }>) {
  if (feedback.kind === 'error') {
    return (
      <span role="alert" className={`${className} text-error`}>
        {feedback.text}
      </span>
    );
  }
  return (
    <output className={`${className} text-pass`}>
      {feedback.text}
    </output>
  );
}

function FailedJobReasonCell({ job }: Readonly<{ job: FailedJob }>) {
  return (
    // Errors can be long multi-line stack text or unbroken IDs: clamp and allow breaking anywhere.
    <span
      className="line-clamp-3 break-words [overflow-wrap:anywhere]"
      title={job.failedReason}
    >
      {job.failedReason.replace(/\s+/g, ' ').trim()}
    </span>
  );
}

function FailedJobTimeCell({ job }: Readonly<{ job: FailedJob }>) {
  const date = new Date(job.timestamp);
  return (
    <time dateTime={date.toISOString()}>
      <span className="block whitespace-nowrap">{date.toLocaleDateString()}</span>
      <span className="block whitespace-nowrap">
        {date.toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        })}
      </span>
    </time>
  );
}

function FailedJobActionCell({
  job,
  isRetrying,
  feedback,
  onRetry,
}: Readonly<{
  job: FailedJob;
  isRetrying: boolean;
  feedback?: RetryFeedback;
  onRetry: (queueName: string, jobId: string) => void;
}>) {
  if (!job.id || !job.queueName) return null;
  const qName = job.queueName;
  const jId = job.id;

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        size="sm"
        variant="secondary"
        disabled={isRetrying}
        onClick={() => onRetry(qName, jId)}
      >
        {isRetrying ? 'Retrying…' : 'Retry'}
      </Button>
      {feedback && (
        <FeedbackMessage
          feedback={feedback}
          className="max-w-[14rem] text-right text-caption font-medium break-words"
        />
      )}
    </div>
  );
}

function buildFailedJobColumns(params: {
  isRetryingJob: (queueName: string, jobId: string) => boolean;
  retryFeedbackByJob: Record<string, RetryFeedback>;
  onRetry: (queueName: string, jobId: string) => void;
}): DataTableColumn<FailedJob>[] {
  return [
    {
      id: 'queue',
      header: 'Queue',
      className:
        'align-top font-mono text-caption text-on-surface-muted xl:whitespace-nowrap',
      cell: (job) => job.queueName ?? '—',
    },
    {
      id: 'job',
      header: 'Job',
      primary: true,
      className:
        'align-top font-mono text-caption font-medium text-on-surface xl:whitespace-nowrap',
      cell: (job) => job.name,
    },
    {
      id: 'attempts',
      header: 'Attempts',
      className:
        'align-top font-mono text-caption tabular-nums text-on-surface xl:whitespace-nowrap',
      cell: (job) => job.attemptsMade,
    },
    {
      id: 'reason',
      header: 'Reason',
      block: true,
      className: 'min-w-[16rem] max-w-md align-top text-caption text-error',
      cell: (job) => <FailedJobReasonCell job={job} />,
    },
    {
      id: 'time',
      header: 'Time',
      align: 'right',
      className:
        'align-top text-caption tabular-nums text-on-surface-muted xl:whitespace-nowrap',
      cell: (job) => <FailedJobTimeCell job={job} />,
    },
    {
      id: 'action',
      header: 'Action',
      align: 'right',
      emptyText: null,
      className: 'min-w-[9rem] align-top',
      cell: (job) => (
        <FailedJobActionCell
          job={job}
          isRetrying={
            Boolean(job.id && job.queueName) &&
            params.isRetryingJob(job.queueName as string, job.id as string)
          }
          feedback={
            job.id && job.queueName
              ? params.retryFeedbackByJob[jobKey(job.queueName, job.id)]
              : undefined
          }
          onRetry={params.onRetry}
        />
      ),
    },
  ];
}

function PingStatusAlert({
  receipt,
  statusData,
  isError,
  error,
  onRetryCheck,
  onDismiss,
}: Readonly<{
  receipt: PingReceipt;
  statusData?: PingJobStatus;
  isError: boolean;
  error: unknown;
  onRetryCheck: () => void;
  onDismiss: () => void;
}>) {
  const jobSuffix = receipt.jobId ? ` (job ${receipt.jobId})` : '';
  let variant: 'info' | 'success' | 'warning' | 'error' = 'info';
  let title = 'Worker ping queued — waiting for worker…';
  let detail = `Queued in ${receipt.queueName}${jobSuffix} at ${receipt.queuedAt}.`;

  if (isError) {
    const errText =
      error instanceof Error ? error.message : 'status lookup failed.';
    variant = 'warning';
    title = 'Worker ping queued (status check failed)';
    detail = `${detail} Unable to confirm execution: ${errText}`;
  } else if (statusData?.state === 'completed') {
    const finishedSuffix = statusData.finishedAt
      ? ` at ${new Date(statusData.finishedAt).toLocaleTimeString()}`
      : '';
    variant = 'success';
    title = 'Worker ping processed';
    detail = `Job ${statusData.jobId} in ${statusData.queueName} was processed by the worker${finishedSuffix} (attempts: ${statusData.attemptsMade}).`;
  } else if (statusData?.state === 'failed') {
    const attemptWord = statusData.attemptsMade === 1 ? 'attempt' : 'attempts';
    const reasonSuffix = statusData.failedReason
      ? `: ${statusData.failedReason}`
      : '.';
    variant = 'error';
    title = 'Worker ping failed';
    detail = `Job ${statusData.jobId} in ${statusData.queueName} failed after ${statusData.attemptsMade} ${attemptWord}${reasonSuffix}`;
  } else if (statusData?.state === 'active') {
    title = 'Worker ping processing…';
    detail = `Job ${statusData.jobId} in ${statusData.queueName} is currently being processed by a worker.`;
  } else if (statusData?.state === 'delayed') {
    variant = 'warning';
    title = 'Worker ping delayed';
    detail = `Job ${statusData.jobId} in ${statusData.queueName} is delayed in the queue (attempts: ${statusData.attemptsMade}).`;
  }

  return (
    <Alert
      variant={variant}
      title={title}
      action={
        <div className="flex items-center gap-1.5">
          {isError && receipt.jobId && (
            <Button size="sm" variant="secondary" onClick={onRetryCheck}>
              Retry check
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={onDismiss}
            aria-label="Dismiss ping status"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>
      }
    >
      <p>{detail}</p>
    </Alert>
  );
}

function AdminSystemContent() {
  const queryClient = useQueryClient();
  const [pingReceipt, setPingReceipt] = useState<PingReceipt | null>(null);
  const [pingErr, setPingErr] = useState<string | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [retryFeedbackByJob, setRetryFeedbackByJob] = useState<
    Record<string, RetryFeedback>
  >({});
  const [lastRetrySummary, setLastRetrySummary] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  const retryJobMutation = useMutation({
    mutationFn: ({ queueName, jobId }: { queueName: string; jobId: string }) =>
      apiRequest(
        `/admin/system/queues/${encodeURIComponent(queueName)}/jobs/${encodeURIComponent(jobId)}/retry`,
        { method: 'POST' },
      ),
    onMutate: ({ queueName, jobId }) => {
      const key = jobKey(queueName, jobId);
      setLastRetrySummary(null);
      setRetryFeedbackByJob((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    },
    onSuccess: (_res, { queueName, jobId }) => {
      const key = jobKey(queueName, jobId);
      const text = 'Re-queued';
      setRetryFeedbackByJob((prev) => ({
        ...prev,
        [key]: { kind: 'success', text },
      }));
      setLastRetrySummary({
        kind: 'success',
        text: `Job ${jobId} in ${queueName} was re-queued.`,
      });
      void queryClient.invalidateQueries({ queryKey: ['admin-queue-health'] });
    },
    onError: (err: unknown, { queueName, jobId }) => {
      const key = jobKey(queueName, jobId);
      const text =
        err instanceof Error ? err.message : 'Unable to retry job.';
      setRetryFeedbackByJob((prev) => ({
        ...prev,
        [key]: { kind: 'error', text },
      }));
      setLastRetrySummary({
        kind: 'error',
        text: `Failed to retry job ${jobId} in ${queueName}: ${text}`,
      });
    },
  });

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
      apiRequest<{
        jobId?: string;
        queueName?: string;
        correlationId?: string;
      }>('/diagnostics/ping', {
        method: 'POST',
        body: { message: 'admin-console-health-ping' },
      }),
    onMutate: () => {
      setPingErr(null);
      setPingReceipt(null);
    },
    onSuccess: (res) => {
      setPingErr(null);
      setPingReceipt({
        jobId: res.jobId,
        queueName: res.queueName ?? 'diagnostics',
        correlationId: res.correlationId,
        queuedAt: new Date().toLocaleTimeString(),
      });
      void queryClient.invalidateQueries({ queryKey: ['admin-queue-health'] });
    },
    onError: (err: unknown) => {
      setPingReceipt(null);
      setPingErr(
        err instanceof Error ? err.message : 'Unable to enqueue ping job.',
      );
    },
  });

  const pingStatusQuery = useQuery({
    queryKey: ['admin-ping-status', pingReceipt?.jobId],
    enabled: Boolean(pingReceipt?.jobId),
    queryFn: () =>
      apiRequest<PingJobStatus>(
        `/diagnostics/ping/${encodeURIComponent(pingReceipt!.jobId!)}`,
      ),
    retry: false,
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      if (state === 'completed' || state === 'failed') return false;
      if (query.state.error) return false;
      return 1_500;
    },
  });

  const pingState = pingStatusQuery.data?.state;

  useEffect(() => {
    if (pingState === 'completed' || pingState === 'failed') {
      void queryClient.invalidateQueries({ queryKey: ['admin-queue-health'] });
    }
  }, [pingState, queryClient]);

  const allFailedJobs =
    healthQuery.data?.queues.flatMap((q) => q.recentFailedJobs) ?? [];

  const failedJobColumns = buildFailedJobColumns({
    isRetryingJob: (queueName, jobId) =>
      retryJobMutation.isPending &&
      retryJobMutation.variables?.jobId === jobId &&
      retryJobMutation.variables?.queueName === queueName,
    retryFeedbackByJob,
    onRetry: (queueName, jobId) => retryJobMutation.mutate({ queueName, jobId }),
  });

  let healthSection: React.ReactNode = null;
  if (healthQuery.isLoading) {
    healthSection = (
      <Card>
        <SkeletonRows rows={3} label="Loading queue health" />
      </Card>
    );
  } else if (healthQuery.error) {
    healthSection = (
      <Alert
        variant="error"
        action={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void healthQuery.refetch()}
          >
            Retry
          </Button>
        }
      >
        {healthQuery.error instanceof Error
          ? healthQuery.error.message
          : 'Unable to load queue health.'}
      </Alert>
    );
  } else if (healthQuery.data) {
    healthSection = (
      <>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {healthQuery.data.queues.map((q) => {
            const failedCount = q.counts.failed ?? 0;
            const orderedCounts = getOrderedCountEntries(q.counts);
            return (
              <Card key={q.queueName} className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-mono text-body font-semibold text-on-surface">
                    {q.queueName}
                  </h2>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-caption font-semibold tabular-nums ${
                      failedCount > 0
                        ? 'bg-error-container text-on-error-container'
                        : 'bg-surface-subtle text-on-surface-muted'
                    }`}
                  >
                    {q.counts.failed ?? '—'} failed
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                  {orderedCounts.map(([key, value]) => {
                    const style = getQueueStateStyle(key, value);
                    return (
                      <div
                        key={key}
                        className={`rounded-lg border p-2.5 text-center ${style.box}`}
                      >
                        <p
                          className={`text-caption font-semibold uppercase tracking-wide ${style.labelClass}`}
                        >
                          {style.label}
                        </p>
                        <p
                          className={`mt-0.5 font-display text-[18px] font-bold tabular-nums ${style.valueClass}`}
                        >
                          {value}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </Card>
            );
          })}
        </div>

        <Card className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-h3 font-semibold text-on-surface">
              Recent Failed Jobs ({allFailedJobs.length})
            </h2>
            {lastRetrySummary && (
              <FeedbackMessage
                feedback={lastRetrySummary}
                className="text-caption font-medium"
              />
            )}
          </div>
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

      {pingErr && <Alert variant="error">{pingErr}</Alert>}
      {pingReceipt && (
        <PingStatusAlert
          receipt={pingReceipt}
          statusData={pingStatusQuery.data}
          isError={pingStatusQuery.isError}
          error={pingStatusQuery.error}
          onRetryCheck={() => void pingStatusQuery.refetch()}
          onDismiss={() => setPingReceipt(null)}
        />
      )}

      {healthQuery.data && !healthQuery.data.redisConnected && (
        <Alert variant="error" title="Redis unreachable">
          Live queue counts and failed jobs cannot be fetched until Redis
          connectivity is restored.
        </Alert>
      )}

      {allFailedJobs.length > 0 && (
        <Alert
          variant="warning"
          title={`${allFailedJobs.length} recent failed job${allFailedJobs.length === 1 ? '' : 's'} detected`}
        >
          Review the Recent Failed Jobs table below to inspect failure reasons
          or retry affected jobs.
        </Alert>
      )}

      <SystemHealthPanel autoRefresh={autoRefresh} />

      {outcomesQuery.isLoading && (
        <Card className="p-4">
          <SkeletonRows rows={1} label="Loading 24h outcomes" />
        </Card>
      )}
      {outcomesQuery.isError && !outcomesQuery.data && (
        <Alert variant="error">
          24h outcome figures could not be loaded.{' '}
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void outcomesQuery.refetch()}
          >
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
              {outcomesQuery.data.activeMonitors} (
              {outcomesQuery.data.pendingAlerts} alerts)
            </p>
          </div>
          <div>
            <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
              Last Monitoring Run
            </p>
            <p className="mt-1 text-body-sm font-medium text-on-surface">
              {outcomesQuery.data.lastMonitoringRunAt
                ? new Date(
                    outcomesQuery.data.lastMonitoringRunAt,
                  ).toLocaleString()
                : 'No scheduled runs yet'}
            </p>
          </div>
        </Card>
      )}

      {healthSection}
    </>
  );
}

export default function AdminSystemPage() {
  return <AdminSystemContent />;
}
