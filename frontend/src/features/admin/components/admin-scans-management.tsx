'use client';

import { useDebouncedValue } from '@/lib/hooks/use-debounced-value';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ChevronDown,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable, type DataTableColumn, type SortState } from '@/components/ui/data-table';
import { ClearFiltersButton } from '@/components/ui/clear-filters-button';
import { Pagination } from '@/components/ui/pagination';
import { DateCell, ScoreCell } from '@/components/ui/table-cells';
import { apiRequest } from '@/lib/api/client';
import { useDialogFocusTrap } from '@/lib/hooks/use-dialog-focus-trap';
import { Input, Select } from '@/components/ui/field';
import { SkeletonRows } from '@/components/ui/skeleton';

type ScanStatus = 'QUEUED' | 'RUNNING' | 'COMPLETE' | 'PARTIAL' | 'FAILED';
type ScanScope = 'all' | 'anonymous' | 'user';

interface AdminScanItem {
  scanId: string;
  domain: string;
  status: ScanStatus;
  scoreTotal: number | null;
  grade: string | null;
  rulesVersion: string;
  isAnonymous: boolean;
  ownerEmail: string | null;
  failureReason: string | null;
  completedAt: string | null;
  createdAt: string;
}

interface AdminScanCheck {
  checkType: string;
  category: string;
  status: string;
  score: number;
  maxScore: number;
  summary: string | null;
  details: unknown;
}

interface AdminScanDetail {
  scanId: string;
  domain: string;
  status: ScanStatus;
  scoreTotal: number | null;
  scoreDelivery: number | null;
  scoreSecurity: number | null;
  grade: string | null;
  rulesVersion: string;
  failureReason: string | null;
  userId: string | null;
  ownerEmail: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  checks: AdminScanCheck[];
}

function formatDateTime(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleString();
}

function formatTimeOnly(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatRawDetails(details: unknown): string {
  if (details === null || details === undefined) return 'No raw evidence recorded.';
  if (typeof details === 'string') return details;
  try {
    return JSON.stringify(details, null, 2);
  } catch {
    return String(details);
  }
}

function ScanDetailDrawer({
  scanId,
  onClose,
}: Readonly<{
  scanId: string | null;
  onClose: () => void;
}>) {
  const drawerRef = useRef<HTMLElement>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const handleEscape = useCallback(() => onClose(), [onClose]);
  useDialogFocusTrap(Boolean(scanId) && mounted, drawerRef, handleEscape);

  const queryClient = useQueryClient();
  const detailQuery = useQuery({
    queryKey: ['admin-scan-detail', scanId],
    enabled: Boolean(scanId),
    queryFn: () => apiRequest<AdminScanDetail>(`/admin/scans/${scanId}`),
  });

  const retryMutation = useMutation({
    mutationFn: () => apiRequest(`/admin/scans/${scanId}/retry`, { method: 'POST', body: {} }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-scan-detail', scanId] });
      void queryClient.invalidateQueries({ queryKey: ['admin-scans'] });
    },
  });

  if (!scanId || !mounted) return null;

  const detail = detailQuery.data;

  return createPortal(
    <div data-modal-portal="true" className="fixed inset-0 z-40 flex justify-end">
      <button
        type="button"
        aria-label="Close scan detail backdrop"
        onClick={onClose}
        className="fixed inset-0 bg-on-surface/20 backdrop-blur-[1px]"
      />
      <aside
        ref={drawerRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Scan detail inspector"
        className="relative z-50 flex h-full w-full max-w-[480px] flex-col border-l border-outline bg-surface shadow-xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-outline-subtle bg-surface px-6 py-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="truncate font-mono text-[18px] font-semibold text-on-surface">
                {detail?.domain ?? 'Loading scan...'}
              </h2>
              {detail && <StatusBadge status={detail.status} />}
            </div>
            <p className="mt-1 truncate font-mono text-caption text-on-surface-muted">
              Scan ID: {scanId}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close scan detail drawer"
            className="cursor-pointer rounded p-1.5 text-on-surface-muted transition-colors hover:bg-surface-muted hover:text-on-surface"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-6">
          {detailQuery.isLoading && (
            <SkeletonRows rows={4} label="Loading scan evidence" />
          )}

          {detailQuery.error && (
            <div
              role="alert"
              className="rounded-lg border border-error/30 bg-error-container p-3.5 text-body-sm font-medium text-on-error-container"
            >
              {detailQuery.error instanceof Error
                ? detailQuery.error.message
                : 'Unable to load scan detail.'}
            </div>
          )}

          {detail && (
            <>
              <section
                aria-label="Score summary"
                className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-3"
              >
                <div className="flex flex-col gap-1 rounded border border-outline-subtle bg-surface-subtle p-3">
                  <span className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
                    Total Score
                  </span>
                  <span className="font-mono text-body font-semibold tabular-nums text-on-surface">
                    {detail.scoreTotal !== null
                      ? `${detail.scoreTotal}/100${detail.grade ? ` · ${detail.grade}` : ''}`
                      : '—'}
                  </span>
                </div>
                <div className="flex flex-col gap-1 rounded border border-outline-subtle bg-surface-subtle p-3">
                  <span className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
                    Delivery
                  </span>
                  <span className="font-mono text-body font-semibold tabular-nums text-on-surface">
                    {detail.scoreDelivery !== null
                      ? `${detail.scoreDelivery}/100`
                      : '—'}
                  </span>
                </div>
                <div className="flex flex-col gap-1 rounded border border-outline-subtle bg-surface-subtle p-3">
                  <span className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
                    Security
                  </span>
                  <span className="font-mono text-body font-semibold tabular-nums text-on-surface">
                    {detail.scoreSecurity !== null
                      ? `${detail.scoreSecurity}/100`
                      : '—'}
                  </span>
                </div>
              </section>

              <section
                aria-label="Scan metadata"
                className="grid grid-cols-2 gap-x-4 gap-y-3 rounded border border-outline-subtle bg-surface-subtle p-4"
              >
                <div className="flex flex-col gap-0.5">
                  <span className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
                    Owner
                  </span>
                  {detail.ownerEmail ? (
                    <span className="truncate text-body-sm text-on-surface">
                      {detail.ownerEmail}
                    </span>
                  ) : (
                    <span className="inline-flex w-fit items-center rounded-full bg-unassessed-container px-2 py-0.5 text-caption font-semibold text-on-unassessed-container">
                      Anonymous
                    </span>
                  )}
                </div>
                <div className="flex flex-col gap-0.5">
                  <span className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
                    Rules Version
                  </span>
                  <span className="font-mono text-caption text-on-surface">
                    {detail.rulesVersion}
                  </span>
                </div>
                <div className="flex flex-col gap-0.5">
                  <span className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
                    Created
                  </span>
                  <span className="font-mono text-caption tabular-nums text-on-surface-subtle">
                    {formatDateTime(detail.createdAt)}
                  </span>
                </div>
                <div className="flex flex-col gap-0.5">
                  <span className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
                    Started / Completed
                  </span>
                  <span className="font-mono text-caption tabular-nums text-on-surface-subtle">
                    {formatTimeOnly(detail.startedAt)} →{' '}
                    {formatTimeOnly(detail.completedAt)}
                  </span>
                </div>
              </section>

              {(detail.failureReason || detail.status === 'FAILED') && (
                <section
                  aria-label="Failure reason"
                  className="flex items-start gap-2.5 rounded border border-error/30 bg-error-container p-3.5"
                >
                  <AlertCircle
                    className="mt-0.5 h-4 w-4 shrink-0 text-on-error-container"
                    aria-hidden="true"
                  />
                  <div className="flex flex-col gap-0.5">
                    <span className="text-caption font-semibold uppercase tracking-wide text-on-error-container">
                      Failure Reason
                    </span>
                    <p className="font-mono text-caption text-on-error-container">
                      {detail.failureReason
                        ? summariseFailureReason(detail.failureReason)
                        : 'No failure detail was recorded for this scan.'}
                    </p>
                    {detail.status === 'FAILED' && (
                      <div className="mt-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={retryMutation.isPending || retryMutation.isSuccess}
                          onClick={() => retryMutation.mutate()}
                        >
                          {retryMutation.isSuccess
                            ? 'Re-queued'
                            : retryMutation.isPending
                              ? 'Queuing...'
                              : 'Retry scan'}
                        </Button>
                        {retryMutation.isError && (
                          <p role="alert" className="mt-1 text-caption text-error">
                            {retryMutation.error instanceof Error
                              ? retryMutation.error.message
                              : 'Retry failed.'}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </section>
              )}

              <section
                aria-label="Per-check evidence"
                className="flex flex-col gap-2.5"
              >
                <h3 className="font-display text-body font-semibold text-on-surface">
                  Per-Check Evidence ({detail.checks.length})
                </h3>
                {detail.checks.length === 0 ? (
                  <p className="rounded border border-outline-subtle bg-surface-subtle p-4 text-body-sm text-on-surface-muted">
                    No per-check results recorded for this scan yet.
                  </p>
                ) : (
                  detail.checks.map((check) => (
                    <div
                      key={`${check.checkType}-${check.category}`}
                      className="flex flex-col gap-2 rounded border border-outline-subtle bg-surface p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-body-sm font-semibold text-on-surface">
                            {check.checkType}
                          </span>
                          <span className="rounded bg-surface-muted px-2 py-0.5 text-caption font-semibold text-on-surface-subtle">
                            {check.category}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-caption tabular-nums text-on-surface-subtle">
                            {check.score}/{check.maxScore}
                          </span>
                          <StatusBadge status={check.status} />
                        </div>
                      </div>
                      {check.summary && (
                        <p className="text-body-sm text-on-surface-subtle">
                          {check.summary}
                        </p>
                      )}
                      {check.details !== null &&
                        check.details !== undefined && (
                          <details className="group">
                            <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-caption font-semibold text-primary hover:underline">
                              <span>View raw evidence</span>
                              <ChevronDown
                                className="h-3.5 w-3.5 transition-transform group-open:rotate-180"
                                aria-hidden="true"
                              />
                            </summary>
                            <pre className="mt-2 max-h-48 overflow-auto rounded bg-surface-muted p-2.5 font-mono text-caption text-on-surface">
                              {formatRawDetails(check.details)}
                            </pre>
                          </details>
                        )}
                    </div>
                  ))
                )}
              </section>
            </>
          )}
        </div>
      </aside>
    </div>,
    document.body,
  );
}

/** Admin-facing: keep the first line and cap length so raw TLS/OpenSSL dumps stay readable. */
function summariseFailureReason(reason: string): string {
  const firstLine = reason.split(/\r?\n/)[0]?.trim() ?? reason;
  return firstLine.length > 180 ? `${firstLine.slice(0, 177)}…` : firstLine;
}

/** Table column id -> API sort key (whitelisted server-side). */
const SCAN_SORT_KEYS: Record<string, string> = {
  domain: 'normalized_domain',
  score: 'score_total',
  status: 'status',
  createdAt: 'created_at',
};

export function AdminScansManagement() {
  const searchParams = useSearchParams();
  const urlSearch = searchParams.get('search') ?? '';
  const [search, setSearch] = useState(() => urlSearch.slice(0, 120));
  const debouncedSearch = useDebouncedValue(search);
  const [scope, setScope] = useState<ScanScope>('all');
  const [statusFilter, setStatusFilter] = useState<'ALL' | ScanStatus>('ALL');
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<SortState | null>(null);
  const [selectedScanId, setSelectedScanId] = useState<string | null>(null);

  // Support deep links such as /admin/scans?search=example.com (e.g. from the domains page).
  useEffect(() => {
    if (urlSearch) {
      setSearch(urlSearch.slice(0, 120));
      setPage(1);
    }
  }, [urlSearch]);

  const scansQuery = useQuery({
    queryKey: ['admin-scans', debouncedSearch, scope, statusFilter, page, sort],
    queryFn: () => {
      const params = new URLSearchParams({
        limit: '20',
        page: String(page),
      });
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
      if (scope !== 'all') params.set('scope', scope);
      if (statusFilter !== 'ALL') params.set('status', statusFilter);
      if (sort) {
        params.set('sort', SCAN_SORT_KEYS[sort.id]);
        params.set('order', sort.direction);
      }
      return apiRequest<{ items: AdminScanItem[]; total: number }>(
        `/admin/scans?${params.toString()}`,
      );
    },
  });

  const scans = scansQuery.data?.items ?? [];
  const totalScans = scansQuery.data?.total ?? 0;
  const hasFilters = Boolean(
    search.trim() || scope !== 'all' || statusFilter !== 'ALL',
  );

  const scanColumns: DataTableColumn<AdminScanItem>[] = [
    {
      id: 'domain',
      header: 'Domain',
      sortable: true,
      primary: true,
      className: 'break-all font-mono text-body-sm font-semibold text-on-surface',
      cell: (scan) => scan.domain,
    },
    {
      id: 'owner',
      header: 'Source / Owner',
      cell: (scan) =>
        scan.isAnonymous ? (
          <span className="inline-flex items-center rounded-full bg-unassessed-container px-2.5 py-0.5 text-caption font-semibold text-on-unassessed-container">
            Anonymous
          </span>
        ) : (
          <span className="text-body-sm text-on-surface-subtle">
            {scan.ownerEmail ?? 'Registered user'}
          </span>
        ),
    },
    {
      id: 'score',
      header: 'Score & Grade',
      sortable: true,
      cell: (scan) => <ScoreCell score={scan.scoreTotal} grade={scan.grade} />,
    },
    {
      id: 'status',
      header: 'Status',
      sortable: true,
      cell: (scan) => <StatusBadge status={scan.status} />,
    },
    {
      id: 'rules',
      header: 'Rules',
      cell: (scan) => (
        <span className="inline-flex items-center rounded bg-surface-muted px-2 py-0.5 font-mono text-caption text-on-surface-subtle">
          {scan.rulesVersion}
        </span>
      ),
    },
    {
      id: 'createdAt',
      header: 'Scanned At',
      sortable: true,
      cell: (scan) => <DateCell value={scan.createdAt} />,
    },
    {
      id: 'action',
      header: 'Action',
      align: 'right',
      cell: (scan) => (
        <Button size="sm" variant="secondary" onClick={() => setSelectedScanId(scan.scanId)}>
          Inspect
        </Button>
      ),
    },
  ];

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-body-sm text-on-surface-muted">
          Inspect public anonymous scans and registered user domain scans across
          the platform.
        </p>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void scansQuery.refetch()}
          disabled={scansQuery.isFetching}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${scansQuery.isFetching ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Refresh</span>
        </Button>
      </div>

      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-on-surface-muted"
              aria-hidden="true"
            />
            <label htmlFor="admin-scan-search" className="sr-only">
              Search by domain
            </label>
            <Input
              id="admin-scan-search"
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search by domain (e.g. shopify-store.com)..."
              className="h-9 w-full rounded-md border border-outline bg-surface pl-9 pr-3 text-body-sm text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:outline-none sm:w-80"
            />
          </div>

          <div
            role="group"
            aria-label="Scan scope filter"
            className="inline-flex items-center gap-1 rounded-md border border-outline-subtle bg-surface-muted p-1"
          >
            {(
              [
                { value: 'all', label: 'All Scans' },
                { value: 'anonymous', label: 'Public / Anonymous' },
                { value: 'user', label: 'Registered Users' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={scope === opt.value}
                onClick={() => {
                  setScope(opt.value);
                  setPage(1);
                }}
                className={`cursor-pointer rounded px-3 py-1 text-caption font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  scope === opt.value
                    ? 'bg-surface text-on-surface shadow-sm'
                    : 'text-on-surface-subtle hover:text-on-surface'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="admin-scan-status" className="sr-only">
            Filter by status
          </label>
          <Select
            id="admin-scan-status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as 'ALL' | ScanStatus);
              setPage(1);
            }}
            className="w-auto h-9 rounded-md border border-outline bg-surface px-3 text-body-sm text-on-surface focus:border-primary focus:outline-none"
          >
            <option value="ALL">All Statuses</option>
            <option value="COMPLETE">Complete</option>
            <option value="PARTIAL">Partial</option>
            <option value="FAILED">Failed</option>
            <option value="RUNNING">Running</option>
            <option value="QUEUED">Queued</option>
          </Select>

          {hasFilters && (
            <ClearFiltersButton
              onClick={() => {
                setSearch('');
                setScope('all');
                setStatusFilter('ALL');
                setPage(1);
              }}
            />
          )}
        </div>
      </Card>

      <Card className="overflow-hidden" padding="none">
        <DataTable
          caption="Domain scans"
          columns={scanColumns}
          rows={scans}
          getRowKey={(scan) => scan.scanId}
          sort={sort}
          onSortChange={(next) => {
            setSort(next);
            setPage(1);
          }}
          isLoading={scansQuery.isLoading}
          loadingLabel="Loading domain scans"
          error={
            scansQuery.error
              ? scansQuery.error instanceof Error
                ? scansQuery.error.message
                : 'Unable to load domain scans.'
              : null
          }
          onRetry={() => void scansQuery.refetch()}
          emptyTitle="No scans matched your filters"
          emptyDescription="Try widening the scope, status or domain search."
          rowClassName={(scan) =>
            scan.scanId === selectedScanId ? 'bg-primary-container/60' : undefined
          }
        />

        <Pagination
          page={page}
          limit={20}
          total={totalScans}
          onPageChange={setPage}
          isLoading={scansQuery.isFetching}
        />
      </Card>

      <ScanDetailDrawer
        scanId={selectedScanId}
        onClose={() => setSelectedScanId(null)}
      />
    </>
  );
}
