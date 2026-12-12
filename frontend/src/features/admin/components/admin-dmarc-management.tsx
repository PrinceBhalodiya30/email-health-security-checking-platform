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
import { toRangeBound } from './admin-notifications-management';
import { TypedConfirmDialog } from './typed-confirm-dialog';

interface DmarcStats {
  failedImports: number;
  duplicateImports: number;
  stuckImports: number;
  failuresByErrorCode: Array<{ errorCode: string; count: number }>;
  storage: {
    importCount: number;
    totalBytes: number;
    oldestReceivedAt: string | null;
    expiringWithin7Days: number;
  };
  parsedReports: number;
}

interface ImportRow {
  id: string;
  fileName: string;
  sizeBytes: number;
  status: string;
  errorCode: string | null;
  errorDetail: string | null;
  receivedAt: string;
  domain: { id: string; name: string };
  retryable: boolean;
}

interface ImportList {
  items: ImportRow[];
  total: number;
}

const STATUSES = ['RECEIVED', 'QUEUED', 'PROCESSING', 'PROCESSED', 'DUPLICATE', 'FAILED'];

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function Stat({ label, value }: Readonly<{ label: string; value: string | number }>) {
  return (
    <div>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
        {label}
      </p>
      <p className="mt-1 font-mono text-[18px] font-bold text-on-surface">{value}</p>
    </div>
  );
}

export function AdminDmarcManagement() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [reprocessOpen, setReprocessOpen] = useState(false);
  const [reprocessError, setReprocessError] = useState<string | null>(null);

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), 5000);
    return () => clearTimeout(timer);
  }, [message]);
  const debouncedSearch = useDebouncedValue(search, 300);
  const debouncedErrorCode = useDebouncedValue(errorCode, 300);
  const hasFilters = Boolean(status || search || errorCode || from || to);

  const clearFilters = () => {
    setStatus('');
    setSearch('');
    setErrorCode('');
    setFrom('');
    setTo('');
    setPage(1);
  };

  const params = new URLSearchParams({ page: String(page), limit: '20' });
  if (status) params.set('status', status);
  if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
  // The API only accepts upper-case codes such as INVALID_REPORT (A-Z and _).
  const code = debouncedErrorCode.trim().toUpperCase();
  if (/^[A-Z_]{3,60}$/.test(code)) params.set('errorCode', code);
  const fromIso = toRangeBound(from, false);
  const toIso = toRangeBound(to, true);
  if (fromIso) params.set('from', fromIso);
  if (toIso) params.set('to', toIso);

  const statsQuery = useQuery({
    queryKey: ['admin-dmarc-stats'],
    queryFn: () => apiRequest<DmarcStats>('/admin/dmarc/stats?window=30d'),
    refetchInterval: 30_000,
  });
  const importsQuery = useQuery({
    queryKey: ['admin-dmarc-imports', params.toString()],
    queryFn: () => apiRequest<ImportList>(`/admin/dmarc/imports?${params.toString()}`),
    refetchInterval: 30_000,
  });

  const retry = useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ enqueued: boolean }>(`/admin/dmarc/imports/${id}/retry`, {
        method: 'POST',
      }),
    onSuccess: (res) => {
      setMessage(
        res.enqueued
          ? 'Import re-queued.'
          : 'Import marked QUEUED; the recovery sweep will pick it up when Redis is reachable.',
      );
      void queryClient.invalidateQueries({ queryKey: ['admin-dmarc-imports'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-dmarc-stats'] });
    },
    onError: (err: unknown) => setMessage(err instanceof Error ? err.message : 'Retry failed.'),
  });

  const reprocess = useMutation({
    mutationFn: (reason: string) =>
      apiRequest<{ domains: number; enqueued: number; alreadyQueued: number }>(
        '/admin/dmarc/reprocess',
        { method: 'POST', body: { reason } },
      ),
    onSuccess: (res) => {
      setReprocessOpen(false);
      setReprocessError(null);
      setMessage(
        res.domains === 0
          ? 'No processed reports to reprocess.'
          : `Reprocessing queued for ${res.enqueued} domain(s)${res.alreadyQueued > 0 ? `; ${res.alreadyQueued} already in progress` : ''}.`,
      );
      void queryClient.invalidateQueries({ queryKey: ['admin-dmarc-stats'] });
    },
    onError: (err: unknown) =>
      setReprocessError(err instanceof Error ? err.message : 'Could not queue reprocessing.'),
  });

  const stats = statsQuery.data;
  const imports = importsQuery.data;

  return (
    <div className="space-y-4">
      {/* The page title lives in the admin shell header. */}
      <p className="text-[13px] text-on-surface-muted">
        Import status, parsing failures, duplicates and storage (status counts: last 30 days).
      </p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-[12px] text-on-surface-muted">
          Reprocess re-parses stored reports with the current sender-identification rules.
          Existing data is kept for any report that can no longer be parsed.
        </p>
        <Button
          size="sm"
          variant="secondary"
          disabled={reprocess.isPending}
          onClick={() => {
            setReprocessError(null);
            setReprocessOpen(true);
          }}
        >
          Reprocess old reports
        </Button>
      </div>

      {statsQuery.isError && (
        <p role="alert" className="text-[13px] text-error">
          Unable to load DMARC statistics.
        </p>
      )}
      {stats && (
        <Card className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label="Failed" value={stats.failedImports} />
          <Stat label="Duplicates" value={stats.duplicateImports} />
          <Stat label="Pending / stuck" value={stats.stuckImports} />
          <Stat label="Parsed reports" value={stats.parsedReports} />
          <Stat label="Stored files" value={stats.storage.importCount} />
          <Stat label="Storage" value={formatBytes(stats.storage.totalBytes)} />
        </Card>
      )}
      {stats && stats.failuresByErrorCode.length > 0 && (
        <Card className="space-y-2 p-4">
          <h2 className="text-[14px] font-semibold text-on-surface">Parsing failures by reason</h2>
          <ul className="flex flex-wrap gap-2 text-[12px]">
            {stats.failuresByErrorCode.map((f) => (
              <li
                key={f.errorCode}
                className="rounded-full border border-outline-subtle bg-surface-subtle px-3 py-1 font-mono"
              >
                {f.errorCode}: {f.count}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {stats && stats.storage.expiringWithin7Days > 0 && (
        <p className="text-[12px] text-on-surface-muted">
          {stats.storage.expiringWithin7Days} stored file(s) expire within 7 days.
        </p>
      )}

      <Card className="flex flex-wrap items-end gap-3 p-4">
        <label className="relative min-w-[220px] flex-1 text-[12px] font-semibold text-on-surface-muted">
          Search file name or domain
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
          Error code
          <input
            value={errorCode}
            placeholder="INVALID_REPORT"
            onChange={(e) => {
              setErrorCode(e.target.value);
              setPage(1);
            }}
            className="mt-1 block rounded-lg border border-outline bg-surface px-3 py-2 font-mono text-[13px] font-normal"
          />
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
            className="mt-1 block rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] font-normal"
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
            className="mt-1 block rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] font-normal"
          />
        </label>
        <label className="text-[12px] font-semibold text-on-surface-muted">
          Import status
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            className="mt-1 block rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] font-normal"
          >
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        {hasFilters && <ClearFiltersButton onClick={clearFilters} />}
      </Card>

      {message && (
        <p role="status" className="text-[13px] text-on-surface">
          {message}
        </p>
      )}

      <Card className="p-0">
        <div className="overflow-x-auto">
          <table className="responsive-table w-full border-collapse text-left text-[12px]">
            <thead>
              <tr className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
                <th scope="col" className="px-4 py-2.5">Received</th>
                <th scope="col" className="px-4 py-2.5">Domain</th>
                <th scope="col" className="px-4 py-2.5">File</th>
                <th scope="col" className="px-4 py-2.5">Size</th>
                <th scope="col" className="px-4 py-2.5">Status</th>
                <th scope="col" className="px-4 py-2.5">Failure</th>
                <th scope="col" className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-subtle">
              {imports?.items.map((row) => (
                <tr key={row.id}>
                  <td className="px-4 py-2.5 tabular-nums text-on-surface-muted">
                    {new Date(row.receivedAt).toLocaleString()}
                  </td>
                  <td className="px-4 py-2.5 font-mono">{row.domain.name}</td>
                  <td className="max-w-[200px] truncate px-4 py-2.5">{row.fileName}</td>
                  <td className="px-4 py-2.5 tabular-nums">{formatBytes(row.sizeBytes)}</td>
                  <td className="px-4 py-2.5 font-semibold">{row.status}</td>
                  <td className="max-w-[190px] truncate px-4 py-2.5 text-error">
                    {row.errorCode ?? ''}
                    {row.errorDetail ? ` — ${row.errorDetail}` : ''}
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
              {imports && imports.items.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-on-surface-muted">
                    No imports match these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <Pagination
          page={page}
          limit={20}
          total={imports?.total ?? 0}
          onPageChange={setPage}
          isLoading={importsQuery.isFetching}
        />
      </Card>
      <TypedConfirmDialog
        open={reprocessOpen}
        title="Reprocess all processed DMARC reports"
        description="Every processed report is re-parsed in the background. Sender lists are rebuilt, and sender decisions whose sender is re-identified under a different name will need to be set again. This action is recorded in the audit log."
        confirmLabel="Reprocess reports"
        pending={reprocess.isPending}
        error={reprocessError}
        onCancel={() => {
          setReprocessOpen(false);
          setReprocessError(null);
        }}
        onConfirm={({ reason }) => reprocess.mutate(reason)}
      />
    </div>
  );
}
