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
import { toRangeBound } from './admin-notifications-management';
import { TypedConfirmDialog } from './typed-confirm-dialog';
import { Input, Select } from '@/components/ui/field';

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

function queryErrorMessage(error: unknown, fallback: string): string | null {
  if (!error) return null;
  return error instanceof Error ? error.message : fallback;
}

function Stat({ label, value }: Readonly<{ label: string; value: string | number }>) {
  return (
    <div>
      <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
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
  const [retryError, setRetryError] = useState<string | null>(null);
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  const [bulkSummary, setBulkSummary] = useState<string | null>(null);
  const [bulkFailures, setBulkFailures] = useState(0);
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
  const codeInvalid = code !== '' && !/^[A-Z_]{3,60}$/.test(code);
  if (code && !codeInvalid) params.set('errorCode', code);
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

  const retryRequest = (id: string) =>
    apiRequest<{ enqueued: boolean }>(`/admin/dmarc/imports/${id}/retry`, {
      method: 'POST',
    });
  const retry = useMutation({
    mutationFn: retryRequest,
    onMutate: () => setRetryError(null),
    onSuccess: (res) => {
      setMessage(
        res.enqueued
          ? 'Import re-queued.'
          : 'Import marked QUEUED; the recovery sweep will pick it up when Redis is reachable.',
      );
      void queryClient.invalidateQueries({ queryKey: ['admin-dmarc-imports'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-dmarc-stats'] });
    },
    onError: (err: unknown) => setRetryError(err instanceof Error ? err.message : 'Retry failed.'),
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
  const bulkRunning = bulk !== null;
  const retryableFailed = (imports?.items ?? []).filter((r) => r.status === 'FAILED' && r.retryable);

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
    setBulkSummary(`Retried ${ok} of ${ids.length} failed import(s).`);
    void queryClient.invalidateQueries({ queryKey: ['admin-dmarc-imports'] });
    void queryClient.invalidateQueries({ queryKey: ['admin-dmarc-stats'] });
  };

  const importColumns: DataTableColumn<ImportRow>[] = [
    {
      id: 'received',
      header: 'Received',
      cell: (row) => <DateCell value={row.receivedAt} />,
    },
    { id: 'domain', header: 'Domain', primary: true, className: 'break-all font-mono font-semibold', cell: (row) => row.domain.name },
    { id: 'file', header: 'File', className: 'min-w-[9rem] text-body-sm', cell: (row) => <ClampText>{row.fileName}</ClampText> },
    { id: 'size', header: 'Size', align: 'right', className: 'whitespace-nowrap tabular-nums', cell: (row) => formatBytes(row.sizeBytes) },
    { id: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    {
      id: 'failure',
      header: 'Failure',
      block: true,
      emptyText: null,
      className: 'min-w-[10rem] text-caption text-error',
      cell: (row) => {
        const text = `${row.errorCode ?? ''}${row.errorCode && row.errorDetail ? ' — ' : ''}${row.errorDetail ?? ''}`;
        return text ? <ClampText>{text}</ClampText> : null;
      },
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
        Import status, parsing failures, duplicates and storage (status counts: last 30 days).
      </p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-caption text-on-surface-muted">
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
        <p role="alert" className="text-body-sm text-error">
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
          <h2 className="text-body font-semibold text-on-surface">Parsing failures by reason</h2>
          <ul className="flex flex-wrap gap-2 text-caption">
            {stats.failuresByErrorCode.map((f) => (
              <li key={f.errorCode}>
                <button
                  type="button"
                  aria-pressed={code === f.errorCode}
                  title="Filter imports by this error code"
                  onClick={() => {
                    setErrorCode(f.errorCode);
                    setPage(1);
                  }}
                  className="rounded-full border border-outline-subtle bg-surface-subtle px-3 py-1 font-mono hover:bg-surface-muted aria-pressed:border-primary"
                >
                  {f.errorCode}: {f.count}
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {stats && stats.storage.expiringWithin7Days > 0 && (
        <p className="text-caption text-on-surface-muted">
          {stats.storage.expiringWithin7Days} stored file(s) expire within 7 days.
        </p>
      )}

      <Card className="flex flex-wrap items-end gap-3 p-4">
        <label className="relative min-w-[220px] flex-1 text-caption font-semibold text-on-surface-muted">
          Search file name or domain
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
          Error code
          <Input
            value={errorCode}
            placeholder="INVALID_REPORT"
            onChange={(e) => {
              setErrorCode(e.target.value);
              setPage(1);
            }}
            aria-invalid={codeInvalid || undefined}
            className="mt-1 block w-auto rounded-lg border border-outline bg-surface px-3 py-2 font-mono text-body-sm font-normal"
          />
          {codeInvalid && (
            <span role="status" className="mt-1 block text-caption font-normal text-warn">
              Use 3-60 letters or underscores; filter not applied.
            </span>
          )}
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
            className="mt-1 block w-auto rounded-lg border border-outline bg-surface px-3 py-2 text-body-sm font-normal"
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
            className="mt-1 block w-auto rounded-lg border border-outline bg-surface px-3 py-2 text-body-sm font-normal"
          />
        </label>
        <label className="text-caption font-semibold text-on-surface-muted">
          Import status
          <Select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            className="mt-1 block w-auto rounded-lg border border-outline bg-surface px-3 py-2 text-body-sm font-normal"
          >
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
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
        <p role="status" className="text-body-sm text-on-surface">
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
          {bulkFailures} import(s) could not be retried. They remain FAILED; try again or retry them individually.
        </Alert>
      )}

      <Card className="overflow-hidden" padding="none">
        <DataTable
          caption="DMARC report imports"
          columns={importColumns}
          rows={imports?.items ?? []}
          getRowKey={(row) => row.id}
          isLoading={importsQuery.isLoading}
          error={queryErrorMessage(importsQuery.error, 'Unable to load DMARC imports.')}
          onRetry={() => void importsQuery.refetch()}
          loadingLabel="Loading DMARC imports"
          emptyTitle="No imports match these filters."
        />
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
        expectedText="REPROCESS"
        expectedLabel="Type the word below to confirm"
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
