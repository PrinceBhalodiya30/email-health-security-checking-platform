'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  FileText,
  GitCompareArrows,
  Link2,
  Radar,
  Search,
  Trash2,
  Wrench,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  LIVE_QUERY_OPTIONS,
  scansListRefetchInterval,
} from '@/features/live/polling';
import { useCurrentUser } from '@/features/auth/current-user';
import { StatusBadge } from '@/components/ui/badge';
import { Button, getButtonClassName } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ClearFiltersButton } from '@/components/ui/clear-filters-button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Pagination, PaginatedResponse } from '@/components/ui/pagination';
import { useToast } from '@/components/ui/toast';
import { ScanComparisonDrawer } from '@/features/scanner/components/scan-comparison-drawer';
import { apiRequest } from '@/lib/api/client';

interface ScanHistoryItem {
  scanId: string;
  domain: string;
  domainId: string | null;
  source?: string;
  canDelete?: boolean;
  status: string;
  scoreTotal: number | null;
  scoreDelivery: number | null;
  scoreSecurity: number | null;
  grade: string | null;
  createdAt: string;
  completedAt: string | null;
}

interface ScanHistoryResponse {
  items: ScanHistoryItem[];
  total: number;
  page: number;
  limit: number;
}

interface ManagedDomainSummary {
  id: string;
  name: string;
  isVerified: boolean;
}

// Scan job status is not a security verdict; show it as-is (the grade conveys security).
function getScanStatusBadge(status: string): string {
  return status;
}

function getMatchingManagedDomain(
  scan: ScanHistoryItem,
  domains: ManagedDomainSummary[],
): ManagedDomainSummary | undefined {
  if (scan.domainId) return undefined;
  return domains.find(
    (domain) => domain.name.toLowerCase() === scan.domain.toLowerCase(),
  );
}

function ScanHistoryFilters({
  domainFilter,
  statusFilter,
  gradeFilter,
  onDomainFilterChange,
  onStatusFilterChange,
  onGradeFilterChange,
  onClearFilters,
}: Readonly<{
  domainFilter: string;
  statusFilter: string;
  gradeFilter: string;
  onDomainFilterChange: (value: string) => void;
  onStatusFilterChange: (value: string) => void;
  onGradeFilterChange: (value: string) => void;
  onClearFilters: () => void;
}>) {
  const hasFilters = Boolean(domainFilter || statusFilter || gradeFilter);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative flex items-center">
        <label htmlFor="scan-filter-domain" className="sr-only">
          Filter scans by domain
        </label>
        <Search
          className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-on-surface-muted"
          aria-hidden="true"
        />
        <input
          id="scan-filter-domain"
          type="text"
          value={domainFilter}
          onChange={(event) => onDomainFilterChange(event.target.value)}
          placeholder="Filter domain..."
          className="rounded-lg border border-outline bg-surface py-1.5 pl-8 pr-3 text-[13px] text-on-surface focus:border-primary focus:outline-none"
        />
      </div>
      <label htmlFor="scan-filter-status" className="sr-only">
        Filter scans by status
      </label>
      <select
        id="scan-filter-status"
        value={statusFilter}
        onChange={(event) => onStatusFilterChange(event.target.value)}
        className="rounded-lg border border-outline bg-surface px-2.5 py-1.5 text-[13px] text-on-surface"
      >
        <option value="">All Statuses</option>
        <option value="QUEUED">QUEUED</option>
        <option value="RUNNING">RUNNING</option>
        <option value="COMPLETE">COMPLETE</option>
        <option value="PARTIAL">PARTIAL</option>
        <option value="FAILED">FAILED</option>
      </select>
      <label htmlFor="scan-filter-grade" className="sr-only">
        Filter scans by grade
      </label>
      <select
        id="scan-filter-grade"
        value={gradeFilter}
        onChange={(event) => onGradeFilterChange(event.target.value)}
        className="rounded-lg border border-outline bg-surface px-2.5 py-1.5 text-[13px] text-on-surface"
      >
        <option value="">All Grades</option>
        {['A', 'B', 'C', 'D', 'E', 'F'].map((grade) => (
          <option key={grade} value={grade}>
            Grade {grade}
          </option>
        ))}
      </select>
      {hasFilters && <ClearFiltersButton onClick={onClearFilters} />}
    </div>
  );
}

interface ScanRowProps {
  scan: ScanHistoryItem;
  matchedDomain: ManagedDomainSummary | undefined;
  isSelected: boolean;
  selectionDisabled: boolean;
  isLinking: boolean;
  isDeleting: boolean;
  onToggleSelect: (scan: ScanHistoryItem) => void;
  onLinkDomain: (scanId: string, domainId: string) => void;
  onDeleteScan: (scanId: string, domain: string) => void;
}

function ScanDomainCell({ scan }: Readonly<{ scan: ScanHistoryItem }>) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="break-all font-mono font-semibold text-on-surface">
        {scan.domain}
      </span>
      {scan.source === 'MONITOR' && (
        <span className="shrink-0 rounded-full bg-surface-muted px-2 py-0.5 font-sans text-[10px] font-semibold uppercase tracking-wide text-on-surface-muted">
          Monitor
        </span>
      )}
    </div>
  );
}

function ScanScore({ scan }: Readonly<{ scan: ScanHistoryItem }>) {
  if (scan.scoreTotal === null) {
    return <span className="text-on-surface-muted">—</span>;
  }
  return (
    <span className="whitespace-nowrap font-mono font-semibold text-on-surface">
      {scan.scoreTotal}/100{' '}
      <span className="text-on-surface-muted">({scan.grade ?? '—'})</span>
    </span>
  );
}

function ScanDate({ value }: Readonly<{ value: string }>) {
  const date = new Date(value);
  return (
    <time dateTime={value} className="block text-on-surface-muted">
      <span className="block whitespace-nowrap">
        {date.toLocaleDateString()}
      </span>
      <span className="block whitespace-nowrap text-[12px]">
        {date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
      </span>
    </time>
  );
}

function ScanActions({
  scan,
  matchedDomain,
  isLinking,
  isDeleting,
  onLinkDomain,
  onDeleteScan,
}: Readonly<
  Pick<
    ScanRowProps,
    | 'scan'
    | 'matchedDomain'
    | 'isLinking'
    | 'isDeleting'
    | 'onLinkDomain'
    | 'onDeleteScan'
  >
>) {
  return (
    <>
      {matchedDomain && (
        <Button
          size="sm"
          variant="secondary"
          disabled={isLinking}
          onClick={() => onLinkDomain(scan.scanId, matchedDomain.id)}
        >
          <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Link Domain</span>
        </Button>
      )}
      <Link
        href={`/dashboard/scans/${scan.scanId}`}
        className={getButtonClassName('secondary', 'sm')}
      >
        <FileText className="h-3.5 w-3.5" aria-hidden="true" />
        <span>View Report</span>
      </Link>
      <Link
        href={`/dashboard/fix-wizard/${scan.scanId}`}
        className={getButtonClassName('secondary', 'sm')}
      >
        <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Fix Wizard</span>
      </Link>
      {scan.canDelete !== false && scan.source !== 'MONITOR' && (
        <Button
          size="sm"
          variant="secondary"
          disabled={isDeleting}
          aria-label={`Delete scan for ${scan.domain}`}
          onClick={() => onDeleteScan(scan.scanId, scan.domain)}
          className="text-error hover:bg-error-container hover:text-on-error-container"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Delete</span>
        </Button>
      )}
    </>
  );
}

function ScanSelectBox({
  scan,
  isSelected,
  selectionDisabled,
  onToggleSelect,
}: Readonly<
  Pick<
    ScanRowProps,
    'scan' | 'isSelected' | 'selectionDisabled' | 'onToggleSelect'
  >
>) {
  return (
    <input
      type="checkbox"
      checked={isSelected}
      disabled={selectionDisabled}
      aria-label={`Select scan for ${scan.domain} to compare`}
      onChange={() => onToggleSelect(scan)}
      className="h-4 w-4 shrink-0 cursor-pointer rounded border-outline accent-primary disabled:cursor-not-allowed disabled:opacity-40"
    />
  );
}

/** Desktop (xl+) table row. */
function ScanHistoryRow(props: Readonly<ScanRowProps>) {
  const { scan } = props;
  return (
    <tr className="align-middle hover:bg-surface-subtle/60">
      <td className="px-4 py-4">
        <ScanSelectBox {...props} />
      </td>
      <td className="px-3 py-4">
        <ScanDomainCell scan={scan} />
      </td>
      <td className="px-3 py-4">
        <ScanScore scan={scan} />
      </td>
      <td className="px-3 py-4">
        <StatusBadge
          status={getScanStatusBadge(scan.status)}
          className="whitespace-normal leading-snug sm:whitespace-normal"
        />
      </td>
      <td className="px-3 py-4">
        <ScanDate value={scan.createdAt} />
      </td>
      <td className="px-4 py-4">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <ScanActions {...props} />
        </div>
      </td>
    </tr>
  );
}

/** Mobile / tablet (<xl) card. */
function ScanHistoryCard(props: Readonly<ScanRowProps>) {
  const { scan } = props;
  return (
    <li className="space-y-3 px-4 py-4">
      <div className="flex items-start gap-3">
        <div className="pt-1">
          <ScanSelectBox {...props} />
        </div>
        <div className="min-w-0 flex-1">
          <ScanDomainCell scan={scan} />
          <div className="mt-1 text-[12px] text-on-surface-muted">
            {new Date(scan.createdAt).toLocaleString()}
          </div>
        </div>
        <div className="shrink-0 text-right text-[13px]">
          <ScanScore scan={scan} />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 pl-7">
        <StatusBadge status={getScanStatusBadge(scan.status)} />
      </div>
      <div className="grid grid-cols-2 gap-2 pl-7 sm:flex sm:flex-wrap">
        <ScanActions {...props} />
      </div>
    </li>
  );
}

function ScanHistoryRows({
  layout,
  scans,
  domains,
  selectedScans,
  isLoading,
  error,
  isLinking,
  isDeleting,
  onToggleSelect,
  onRetry,
  onLinkDomain,
  onDeleteScan,
}: Readonly<{
  layout: 'table' | 'cards';
  scans: ScanHistoryItem[];
  domains: ManagedDomainSummary[];
  selectedScans: ScanHistoryItem[];
  isLoading: boolean;
  error: unknown;
  isLinking: boolean;
  isDeleting: boolean;
  onToggleSelect: (scan: ScanHistoryItem) => void;
  onRetry: () => void;
  onLinkDomain: (scanId: string, domainId: string) => void;
  onDeleteScan: (scanId: string, domain: string) => void;
}>) {
  const stateRow = (content: React.ReactNode, key: string) =>
    layout === 'table' ? (
      <tr key={key}>
        <td colSpan={6} className="px-5 py-10 text-center">
          {content}
        </td>
      </tr>
    ) : (
      <li key={key} className="px-4 py-10 text-center">
        {content}
      </li>
    );

  if (isLoading) {
    return stateRow(
      <span className="text-on-surface-muted">Loading scan history...</span>,
      'loading',
    );
  }
  if (error) {
    return stateRow(
      <div className="flex flex-col items-center gap-3 text-[13px] text-error">
        <span>
          {error instanceof Error
            ? error.message
            : 'Unable to load scan history.'}
        </span>
        <Button size="sm" variant="secondary" onClick={onRetry}>
          Retry
        </Button>
      </div>,
      'error',
    );
  }
  if (scans.length === 0) {
    return stateRow(
      <span className="text-on-surface-muted">
        No scans match your current filters.
      </span>,
      'empty',
    );
  }

  const activeDomain = selectedScans[0]?.domain.toLowerCase() ?? null;

  return scans.map((scan) => {
    const isSelected = selectedScans.some((s) => s.scanId === scan.scanId);
    const differentDomain =
      activeDomain !== null && scan.domain.toLowerCase() !== activeDomain;
    const limitReached = selectedScans.length >= 2 && !isSelected;

    const Row = layout === 'table' ? ScanHistoryRow : ScanHistoryCard;
    return (
      <Row
        key={scan.scanId}
        scan={scan}
        matchedDomain={getMatchingManagedDomain(scan, domains)}
        isSelected={isSelected}
        selectionDisabled={differentDomain || limitReached}
        isLinking={isLinking}
        isDeleting={isDeleting}
        onToggleSelect={onToggleSelect}
        onLinkDomain={onLinkDomain}
        onDeleteScan={onDeleteScan}
      />
    );
  });
}

function ScansHistoryContent({ userId }: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [domainFilter, setDomainFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [gradeFilter, setGradeFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [claimMsg, setClaimMsg] = useState<string | null>(null);
  const [claimErr, setClaimErr] = useState<string | null>(null);
  const [pendingDeleteScan, setPendingDeleteScan] = useState<{
    scanId: string;
    domain: string;
  } | null>(null);
  const [selectedScans, setSelectedScans] = useState<ScanHistoryItem[]>([]);
  const [comparePair, setComparePair] = useState<{
    baselineScanId: string;
    targetScanId: string;
  } | null>(null);

  useEffect(() => {
    if (!claimMsg) return;
    const timer = setTimeout(() => setClaimMsg(null), 4000);
    return () => clearTimeout(timer);
  }, [claimMsg]);

  const params = new URLSearchParams({
    limit: String(pageSize),
    page: String(page),
  });
  if (domainFilter.trim()) params.set('domain', domainFilter.trim());
  if (statusFilter) params.set('status', statusFilter);
  if (gradeFilter) params.set('grade', gradeFilter);

  const scansQuery = useQuery({
    queryKey: [
      'scans',
      userId,
      domainFilter,
      statusFilter,
      gradeFilter,
      page,
      pageSize,
    ],
    queryFn: () => apiRequest<ScanHistoryResponse>(`/scans?${params.toString()}`),
    // Poll only while a visible row is still queued/running.
    refetchInterval: (query) =>
      scansListRefetchInterval(query.state.data?.items),
    ...LIVE_QUERY_OPTIONS,
  });

  const domainsQuery = useQuery({
    queryKey: ['domains', userId],
    queryFn: () =>
      apiRequest<PaginatedResponse<ManagedDomainSummary>>(
        '/domains?page=1&limit=100',
      ),
  });

  const linkDomainMutation = useMutation({
    mutationFn: ({ scanId, domainId }: { scanId: string; domainId: string }) =>
      apiRequest(`/scans/${scanId}/link-domain`, {
        method: 'POST',
        body: { domainId },
      }),
    onMutate: () => {
      setClaimErr(null);
      setClaimMsg(null);
    },
    onSuccess: () => {
      setClaimErr(null);
      setClaimMsg('Scan linked to managed domain.');
      void queryClient.invalidateQueries({ queryKey: ['scans', userId] });
    },
    onError: (err: unknown) => {
      setClaimMsg(null);
      setClaimErr(err instanceof Error ? err.message : 'Unable to link domain.');
    },
  });

  const deleteScanMutation = useMutation({
    mutationFn: (scanId: string) =>
      apiRequest(`/scans/${scanId}`, {
        method: 'DELETE',
      }),
    onMutate: () => {
      setClaimErr(null);
      setClaimMsg(null);
    },
    onSuccess: () => {
      setPendingDeleteScan(null);
      showToast('Scan removed from history.', 'success');
      void queryClient.invalidateQueries({ queryKey: ['scans', userId] });
    },
    onError: (err: unknown) => {
      setPendingDeleteScan(null);
      showToast(
        err instanceof Error ? err.message : 'Unable to delete scan.',
        'error',
      );
    },
  });

  const handleToggleSelectScan = (scan: ScanHistoryItem) => {
    setSelectedScans((prev) => {
      const exists = prev.some((s) => s.scanId === scan.scanId);
      if (exists) {
        return prev.filter((s) => s.scanId !== scan.scanId);
      }
      if (prev.length >= 2) return prev;
      if (
        prev.length === 1 &&
        prev[0].domain.toLowerCase() !== scan.domain.toLowerCase()
      ) {
        return prev;
      }
      return [...prev, scan];
    });
  };

  const handleOpenCompare = () => {
    if (selectedScans.length !== 2) return;
    const [first, second] = selectedScans;
    const firstTime = new Date(first.createdAt).getTime();
    const secondTime = new Date(second.createdAt).getTime();
    if (firstTime <= secondTime) {
      setComparePair({
        baselineScanId: first.scanId,
        targetScanId: second.scanId,
      });
    } else {
      setComparePair({
        baselineScanId: second.scanId,
        targetScanId: first.scanId,
      });
    }
  };

  const scans = scansQuery.data?.items ?? [];
  const domains = domainsQuery.data?.items ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[24px] font-bold sm:text-[28px] text-on-surface">
            Scan History &amp; Comparison
          </h1>
          <p className="mt-1 text-[14px] text-on-surface-subtle">
            Filter claimed and monitored scans, open full audit reports, or
            select two scans for the same domain to compare deltas.
          </p>
        </div>
        <Link href="/dashboard" className={getButtonClassName('secondary', 'sm')}>
          <Radar className="h-4 w-4" aria-hidden="true" />
          <span>Quick Scan on Overview</span>
        </Link>
      </div>

      {claimErr && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
        >
          {claimErr}
        </div>
      )}
      {claimMsg && (
        <output className="flex items-center gap-2 rounded-lg border border-pass/30 bg-pass-container p-3 text-[13px] text-on-pass-container">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{claimMsg}</span>
        </output>
      )}

      <Card className="p-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-subtle px-5 py-4">
          <h2 className="text-[16px] font-semibold text-on-surface">
            Saved Scan History
            <span className="sr-only" aria-live="polite">
              {scansQuery.isLoading
                ? ' Loading scans.'
                : ` Showing ${scans.length} of ${scansQuery.data?.total ?? scans.length} scans.`}
            </span>
          </h2>
          <ScanHistoryFilters
            domainFilter={domainFilter}
            statusFilter={statusFilter}
            gradeFilter={gradeFilter}
            onDomainFilterChange={(value) => {
              setDomainFilter(value);
              setPage(1);
            }}
            onStatusFilterChange={(value) => {
              setStatusFilter(value);
              setPage(1);
            }}
            onGradeFilterChange={(value) => {
              setGradeFilter(value);
              setPage(1);
            }}
            onClearFilters={() => {
              setDomainFilter('');
              setStatusFilter('');
              setGradeFilter('');
              setPage(1);
            }}
          />
        </div>

        {selectedScans.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-subtle bg-primary-container/60 px-5 py-2.5 text-[13px]">
            <div className="flex items-center gap-2 font-medium text-on-primary-container">
              <GitCompareArrows className="h-4 w-4" aria-hidden="true" />
              <span>
                {selectedScans.length === 1
                  ? `1 scan selected for ${selectedScans[0].domain} — select 1 more to compare`
                  : `2 scans selected for ${selectedScans[0].domain}`}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setSelectedScans([])}
              >
                Clear selection
              </Button>
              <Button
                size="sm"
                disabled={selectedScans.length !== 2}
                onClick={handleOpenCompare}
              >
                Compare Scans
              </Button>
            </div>
          </div>
        )}

        {/* Desktop (xl and up): real table */}
        <div className="hidden xl:block">
          <table className="w-full table-fixed text-left text-[13px]">
            <colgroup>
              <col className="w-12" />
              <col />
              <col className="w-[120px]" />
              <col className="w-[210px]" />
              <col className="w-[120px]" />
              <col className="w-[300px]" />
            </colgroup>
            <thead className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase text-on-surface-muted">
              <tr>
                <th className="px-4 py-3">
                  <span className="sr-only">Select</span>
                </th>
                <th className="px-3 py-3">Domain</th>
                <th className="px-3 py-3">Score / Grade</th>
                <th className="px-3 py-3">Status</th>
                <th className="px-3 py-3">Date</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-subtle">
              <ScanHistoryRows
                layout="table"
                scans={scans}
                domains={domains}
                selectedScans={selectedScans}
                isLoading={scansQuery.isLoading}
                error={scansQuery.error}
                isLinking={linkDomainMutation.isPending}
                isDeleting={deleteScanMutation.isPending}
                onToggleSelect={handleToggleSelectScan}
                onRetry={() => void scansQuery.refetch()}
                onLinkDomain={(scanId, domainId) =>
                  linkDomainMutation.mutate({ scanId, domainId })
                }
                onDeleteScan={(scanId, domain) =>
                  setPendingDeleteScan({ scanId, domain })
                }
              />
            </tbody>
          </table>
        </div>

        {/* Mobile / tablet (below xl): card list */}
        <ul className="divide-y divide-outline-subtle xl:hidden">
          <ScanHistoryRows
            layout="cards"
            scans={scans}
            domains={domains}
            selectedScans={selectedScans}
            isLoading={scansQuery.isLoading}
            error={scansQuery.error}
            isLinking={linkDomainMutation.isPending}
            isDeleting={deleteScanMutation.isPending}
            onToggleSelect={handleToggleSelectScan}
            onRetry={() => void scansQuery.refetch()}
            onLinkDomain={(scanId, domainId) =>
              linkDomainMutation.mutate({ scanId, domainId })
            }
            onDeleteScan={(scanId, domain) =>
              setPendingDeleteScan({ scanId, domain })
            }
          />
        </ul>

        <Pagination
          page={page}
          limit={pageSize}
          total={scansQuery.data?.total ?? 0}
          onPageChange={setPage}
          onPageSizeChange={(l) => {
            setPageSize(l);
            setPage(1);
          }}
          pageSizeOptions={[10, 20, 50]}
          isLoading={scansQuery.isFetching}
        />
      </Card>

      <ConfirmDialog
        open={Boolean(pendingDeleteScan)}
        title="Remove scan from history?"
        description={
          pendingDeleteScan
            ? `This will permanently remove the scan for ${pendingDeleteScan.domain} from your saved scan history.`
            : ''
        }
        confirmLabel="Delete Scan"
        variant="danger"
        isPending={deleteScanMutation.isPending}
        onCancel={() => setPendingDeleteScan(null)}
        onConfirm={() => {
          if (pendingDeleteScan) {
            deleteScanMutation.mutate(pendingDeleteScan.scanId);
          }
        }}
      />

      <ScanComparisonDrawer
        open={Boolean(comparePair)}
        baselineScanId={comparePair?.baselineScanId ?? null}
        targetScanId={comparePair?.targetScanId ?? null}
        onSwap={() =>
          setComparePair((prev) =>
            prev
              ? {
                  baselineScanId: prev.targetScanId,
                  targetScanId: prev.baselineScanId,
                }
              : null,
          )
        }
        onClose={() => setComparePair(null)}
      />
    </div>
  );
}

export default function DashboardScansPage() {
  const user = useCurrentUser();
  return (
    <ScansHistoryContent userId={user.id} />
  );
}
