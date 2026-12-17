'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { ClearFiltersButton } from '@/components/ui/clear-filters-button';
import { Pagination } from '@/components/ui/pagination';
import { ClampText, DateCell } from '@/components/ui/table-cells';
import { StatusBadge } from '@/components/ui/badge';
import { apiRequest } from '@/lib/api/client';
import { useDebouncedValue } from '@/lib/hooks/use-debounced-value';
import { Input, Select } from '@/components/ui/field';

interface LogRow {
  id: string;
  channel: string;
  subject: string;
  status: string;
  error: string | null;
  createdAt: string;
  recipient: string | null;
  retryable: boolean;
}

interface LogList {
  items: LogRow[];
  total: number;
  byStatus: Record<string, number>;
}

const STATUSES = ['QUEUED', 'SENT', 'DELIVERED', 'BOUNCED', 'FAILED'];
const CHANNELS = ['EMAIL', 'SLACK', 'TEAMS'];

const FIELD_CLASS =
  'mt-1 block w-auto rounded-lg border border-outline bg-surface px-3 py-2 text-body-sm font-normal';

/** Date input (YYYY-MM-DD) to an inclusive ISO-8601 UTC bound, or null if invalid. */
export function toRangeBound(value: string, end: boolean): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return `${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`;
}

function queryErrorMessage(error: unknown, fallback: string): string | null {
  if (!error) return null;
  return error instanceof Error ? error.message : fallback;
}

export function AdminNotificationsManagement() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  const [bulkSummary, setBulkSummary] = useState<string | null>(null);
  const [bulkFailures, setBulkFailures] = useState(0);

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), 5000);
    return () => clearTimeout(timer);
  }, [message]);
  const debouncedSearch = useDebouncedValue(search, 300);
  const hasFilters = Boolean(status || channel || search || from || to);

  const clearFilters = () => {
    setStatus('');
    setChannel('');
    setSearch('');
    setFrom('');
    setTo('');
    setPage(1);
  };

  const params = new URLSearchParams({ page: String(page), limit: '20' });
  if (status) params.set('status', status);
  if (channel) params.set('channel', channel);
  if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
  const fromIso = toRangeBound(from, false);
  const toIso = toRangeBound(to, true);
  if (fromIso) params.set('from', fromIso);
  if (toIso) params.set('to', toIso);

  const logsQuery = useQuery({
    queryKey: ['admin-notification-logs', params.toString()],
    queryFn: () => apiRequest<LogList>(`/admin/notifications/logs?${params.toString()}`),
    refetchInterval: 15_000,
  });

  const retryRequest = (id: string) =>
    apiRequest(`/admin/notifications/logs/${id}/retry`, { method: 'POST' });
  const retry = useMutation({
    mutationFn: retryRequest,
    onMutate: () => setRetryError(null),
    onSuccess: () => {
      setMessage('Notification re-queued for delivery.');
      void queryClient.invalidateQueries({ queryKey: ['admin-notification-logs'] });
    },
    onError: (err) => setRetryError(err instanceof Error ? err.message : 'Retry failed.'),
  });

  const data = logsQuery.data;
  const bulkRunning = bulk !== null;
  const retryableFailed = (data?.items ?? []).filter((r) => r.status === 'FAILED' && r.retryable);

  const retryAllFailed = async () => {
    const ids = retryableFailed.map((r) => r.id);
    if (ids.length === 0 || bulkRunning) return;
    setRetryError(null);
    setBulkSummary(null);
    setBulkFailures(0);
    let ok = 0;
    let failed = 0;
    for (let i = 0; i < ids.length; i += 1) {
      setBulk({ done: i, total: ids.length });
      try {
        await retryRequest(ids[i]);
        ok += 1;
      } catch {
        failed += 1;
      }
    }
    setBulk(null);
    setBulkFailures(failed);
    setBulkSummary(`Retried ${ok} of ${ids.length} failed notification(s).`);
    void queryClient.invalidateQueries({ queryKey: ['admin-notification-logs'] });
  };

  const logColumns: DataTableColumn<LogRow>[] = [
    {
      id: 'created',
      header: 'Created',
      cell: (row) => <DateCell value={row.createdAt} />,
    },
    { id: 'channel', header: 'Channel', className: 'font-mono text-caption', cell: (row) => row.channel },
    {
      id: 'subject',
      header: 'Subject',
      primary: true,
      className: 'min-w-[10rem] text-on-surface',
      cell: (row) => <ClampText>{row.subject}</ClampText>,
    },
    { id: 'recipient', header: 'Recipient', className: 'break-all text-on-surface-subtle', cell: (row) => row.recipient },
    { id: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    {
      id: 'error',
      header: 'Error',
      block: true,
      emptyText: null,
      className: 'min-w-[9rem] text-caption text-error',
      cell: (row) => (row.error ? <ClampText>{row.error}</ClampText> : null),
    },
    {
      id: 'action',
      header: 'Action',
      align: 'right',
      emptyText: null,
      cell: (row) =>
        row.retryable && (
          <Button
            size="sm"
            variant="secondary"
            disabled={bulkRunning || (retry.isPending && retry.variables === row.id)}
            onClick={() => retry.mutate(row.id)}
          >
            {retry.isPending && retry.variables === row.id ? 'Retrying…' : 'Retry'}
          </Button>
        ),
    },
  ];

  return (
    <div className="space-y-4">
      {/* The page title lives in the admin shell header. */}
      <p className="text-body-sm text-on-surface-muted">
        Email, Slack and Teams deliveries. Only FAILED deliveries can be retried.
      </p>

      {data && Object.keys(data.byStatus).length > 0 && (
        <Card className="flex flex-wrap gap-x-8 gap-y-3 p-4">
          {Object.entries(data.byStatus).map(([k, v]) => (
            <div key={k}>
              <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">{k}</p>
              <p className="mt-1 font-mono text-[18px] font-bold text-on-surface">{v}</p>
            </div>
          ))}
        </Card>
      )}

      <Card className="flex flex-wrap items-end gap-3 p-4">
        <label className="relative min-w-[220px] flex-1 text-caption font-semibold text-on-surface-muted">
          Search subject or recipient email
          <Search className="absolute bottom-2.5 left-3 h-4 w-4" aria-hidden="true" />
          <Input
            value={search}
            placeholder="Subject or recipient..."
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className="mt-1 block w-full rounded-lg border border-outline bg-surface py-2 pl-9 pr-3 text-body-sm font-normal text-on-surface"
          />
        </label>
        <label className="text-caption font-semibold text-on-surface-muted">
          Status
          <Select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            className={FIELD_CLASS}
          >
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
        </label>
        <label className="text-caption font-semibold text-on-surface-muted">
          Channel
          <Select
            value={channel}
            onChange={(e) => {
              setChannel(e.target.value);
              setPage(1);
            }}
            className={FIELD_CLASS}
          >
            <option value="">All</option>
            {CHANNELS.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </Select>
        </label>
        <label className="text-caption font-semibold text-on-surface-muted">
          From
          <Input
            type="date"
            value={from}
            max={to || undefined}
            onChange={(e) => {
              setFrom(e.target.value);
              setPage(1);
            }}
            className={FIELD_CLASS}
          />
        </label>
        <label className="text-caption font-semibold text-on-surface-muted">
          To
          <Input
            type="date"
            value={to}
            min={from || undefined}
            onChange={(e) => {
              setTo(e.target.value);
              setPage(1);
            }}
            className={FIELD_CLASS}
          />
        </label>
        {hasFilters && <ClearFiltersButton onClick={clearFilters} />}
      </Card>

      {retryError && (
        <Alert
          variant="error"
          title="Retry failed"
          action={
            <Button size="sm" variant="secondary" onClick={() => setRetryError(null)}>
              Dismiss
            </Button>
          }
        >
          {retryError}
        </Alert>
      )}
      {message && (
        <p
          role="status"
          className="rounded-lg border border-pass/30 bg-pass-container p-3 text-body-sm text-on-pass-container"
        >
          {message}
        </p>
      )}
      {retryableFailed.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" variant="secondary" disabled={bulkRunning} onClick={() => void retryAllFailed()}>
            Retry all failed on this page
          </Button>
          {bulk && (
            <span role="status" className="text-caption text-on-surface-muted">
              Retrying {Math.min(bulk.done + 1, bulk.total)} of {bulk.total}…
            </span>
          )}
        </div>
      )}
      {bulkSummary && (
        <p role="status" className="text-body-sm text-on-surface">
          {bulkSummary}
        </p>
      )}
      {bulkFailures > 0 && (
        <Alert
          variant="error"
          title="Some retries failed"
          action={
            <Button size="sm" variant="secondary" onClick={() => setBulkFailures(0)}>
              Dismiss
            </Button>
          }
        >
          {bulkFailures} notification(s) could not be retried. They remain FAILED; try again or retry them individually.
        </Alert>
      )}
      <Card className="overflow-hidden" padding="none">
        <DataTable
          caption="Notification deliveries"
          columns={logColumns}
          rows={data?.items ?? []}
          getRowKey={(row) => row.id}
          isLoading={logsQuery.isLoading}
          error={queryErrorMessage(logsQuery.error, 'Unable to load logs.')}
          onRetry={() => void logsQuery.refetch()}
          loadingLabel="Loading notification deliveries"
          emptyTitle="No deliveries match these filters."
        />
        <Pagination
          page={page}
          limit={20}
          total={data?.total ?? 0}
          onPageChange={setPage}
          isLoading={logsQuery.isFetching}
        />
      </Card>
    </div>
  );
}
