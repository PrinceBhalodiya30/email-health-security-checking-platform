'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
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
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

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

  const retry = useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/admin/notifications/logs/${id}/retry`, { method: 'POST' }),
    onSuccess: () => {
      setMessage({ kind: 'ok', text: 'Notification re-queued for delivery.' });
      void queryClient.invalidateQueries({ queryKey: ['admin-notification-logs'] });
    },
    onError: (err) =>
      setMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Retry failed.',
      }),
  });

  const data = logsQuery.data;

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
            disabled={retry.isPending}
            onClick={() => retry.mutate(row.id)}
          >
            Retry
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

      <Card className="flex flex-wrap items-end gap-3 p-4">
        <label className="relative min-w-[220px] flex-1 text-caption font-semibold text-on-surface-muted">
          Search subject or recipient email
          <Search className="absolute bottom-2.5 left-3 h-4 w-4" aria-hidden="true" />
          <Input
            value={search}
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
        {data && (
          <p className="ml-auto text-caption text-on-surface-muted">
            {Object.entries(data.byStatus)
              .map(([k, v]) => `${k}: ${v}`)
              .join(' · ') || 'No deliveries'}
          </p>
        )}
      </Card>

      {message && (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={
            message.kind === 'error'
              ? 'text-body-sm text-error'
              : 'rounded-lg border border-pass/30 bg-pass-container p-3 text-body-sm text-on-pass-container'
          }
        >
          {message.text}
        </p>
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
