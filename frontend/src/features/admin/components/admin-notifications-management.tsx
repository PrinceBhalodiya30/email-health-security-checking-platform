'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ClearFiltersButton } from '@/components/ui/clear-filters-button';
import { Pagination } from '@/components/ui/pagination';
import { apiRequest } from '@/lib/api/client';
import { useDebouncedValue } from '@/lib/hooks/use-debounced-value';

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
  'mt-1 block rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] font-normal';

/** Date input (YYYY-MM-DD) to an inclusive ISO-8601 UTC bound, or null if invalid. */
export function toRangeBound(value: string, end: boolean): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return `${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`;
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

  return (
    <div className="space-y-4">
      {/* The page title lives in the admin shell header. */}
      <p className="text-[13px] text-on-surface-muted">
        Email, Slack and Teams deliveries. Only FAILED deliveries can be retried.
      </p>

      <Card className="flex flex-wrap items-end gap-3 p-4">
        <label className="relative min-w-[220px] flex-1 text-[12px] font-semibold text-on-surface-muted">
          Search subject or recipient email
          <Search className="absolute bottom-2.5 left-3 h-4 w-4" aria-hidden="true" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className="mt-1 block w-full rounded-lg border border-outline bg-surface py-2 pl-9 pr-3 text-[13px] font-normal text-on-surface"
          />
        </label>
        <label className="text-[12px] font-semibold text-on-surface-muted">
          Status
          <select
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
          </select>
        </label>
        <label className="text-[12px] font-semibold text-on-surface-muted">
          Channel
          <select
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
          </select>
        </label>
        <label className="text-[12px] font-semibold text-on-surface-muted">
          From
          <input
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
        <label className="text-[12px] font-semibold text-on-surface-muted">
          To
          <input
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
          <p className="ml-auto text-[12px] text-on-surface-muted">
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
              ? 'text-[13px] text-error'
              : 'rounded-lg border border-pass/30 bg-pass-container p-3 text-[13px] text-on-pass-container'
          }
        >
          {message.text}
        </p>
      )}
      {logsQuery.isError && (
        <p role="alert" className="text-[13px] text-error">
          {logsQuery.error instanceof Error ? logsQuery.error.message : 'Unable to load logs.'}
        </p>
      )}

      <Card className="p-0">
        <div className="overflow-x-auto">
          <table className="responsive-table w-full border-collapse text-left text-[12px]">
            <thead>
              <tr className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
                <th scope="col" className="px-4 py-2.5">Created</th>
                <th scope="col" className="px-4 py-2.5">Channel</th>
                <th scope="col" className="px-4 py-2.5">Subject</th>
                <th scope="col" className="px-4 py-2.5">Recipient</th>
                <th scope="col" className="px-4 py-2.5">Status</th>
                <th scope="col" className="px-4 py-2.5">Error</th>
                <th scope="col" className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-subtle">
              {data?.items.map((row) => (
                <tr key={row.id}>
                  <td className="px-4 py-2.5 tabular-nums text-on-surface-muted">
                    {new Date(row.createdAt).toLocaleString()}
                  </td>
                  <td className="px-4 py-2.5 font-mono">{row.channel}</td>
                  <td className="max-w-[190px] truncate px-4 py-2.5 text-on-surface">
                    {row.subject}
                  </td>
                  <td className="px-4 py-2.5 text-on-surface-subtle">{row.recipient ?? '—'}</td>
                  <td className="px-4 py-2.5 font-semibold">{row.status}</td>
                  <td className="max-w-[150px] truncate px-4 py-2.5 text-error">
                    {row.error ?? ''}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {row.retryable && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={retry.isPending}
                        onClick={() => retry.mutate(row.id)}
                      >
                        Retry
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {data && data.items.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-on-surface-muted">
                    No deliveries match these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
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
