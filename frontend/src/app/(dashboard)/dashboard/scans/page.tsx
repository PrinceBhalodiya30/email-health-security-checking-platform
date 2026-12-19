'use client';

import { PageHeader } from '@/components/ui/page-header';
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
import { Alert } from '@/components/ui/alert';
import { useCurrentUser } from '@/features/auth/current-user';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { StatusBadge } from '@/components/ui/badge';
import { Button, getButtonClassName } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ViewerWorkspaceNotice } from '@/features/workspaces/components/viewer-workspace-notice';
import { ClearFiltersButton } from '@/components/ui/clear-filters-button';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Pagination, PaginatedResponse } from '@/components/ui/pagination';
import { DateCell, RowMenu, ScoreCell, type RowMenuItem } from '@/components/ui/table-cells';
import { useToast } from '@/components/ui/toast';
import { ScanComparisonDrawer } from '@/features/scanner/components/scan-comparison-drawer';
import { apiRequest } from '@/lib/api/client';
import { Input, Select } from '@/components/ui/field';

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
        <Input
          id="scan-filter-domain"
          type="text"
          value={domainFilter}
          onChange={(event) => onDomainFilterChange(event.target.value)}
          placeholder="Filter domain..."
          className="rounded-lg border border-outline bg-surface py-1.5 pl-8 pr-3 text-body-sm text-on-surface focus:border-primary focus:outline-none"
        />
      </div>
      <label htmlFor="scan-filter-status" className="sr-only">
        Filter scans by status
      </label>
      <Select
        id="scan-filter-status"
        value={statusFilter}
        onChange={(event) => onStatusFilterChange(event.target.value)}
        className="w-auto rounded-lg border border-outline bg-surface px-2.5 py-1.5 text-body-sm text-on-surface"
      >
        <option value="">All Statuses</option>
        <option value="QUEUED">Waiting to start</option>
        <option value="RUNNING">In progress</option>
        <option value="COMPLETE">Completed</option>
        <option value="PARTIAL">Completed with gaps</option>
        <option value="FAILED">Could not complete</option>
      </Select>
      <label htmlFor="scan-filter-grade" className="sr-only">
        Filter scans by grade
      </label>
      <Select
        id="scan-filter-grade"
        value={gradeFilter}
        onChange={(event) => onGradeFilterChange(event.target.value)}
        className="w-auto rounded-lg border border-outline bg-surface px-2.5 py-1.5 text-body-sm text-on-surface"
      >
        <option value="">All Grades</option>
        {['A', 'B', 'C', 'D', 'E', 'F'].map((grade) => (
          <option key={grade} value={grade}>
            Grade {grade}
          </option>
        ))}
      </Select>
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
        <span
          title="Scan created by scheduled monitoring"
          className="shrink-0 rounded-full bg-surface-muted px-2 py-0.5 font-sans text-caption font-semibold uppercase tracking-wide text-on-surface-muted"
        >
          Scheduled
        </span>
      )}
    </div>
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
  const canDelete = scan.canDelete !== false && scan.source !== 'MONITOR';
  const menuItems: RowMenuItem[] = [
    ...(matchedDomain
      ? [{
          label: 'Link to domain',
          icon: <Link2 className="h-3.5 w-3.5" aria-hidden="true" />,
          disabled: isLinking,
          onSelect: () => onLinkDomain(scan.scanId, matchedDomain.id),
        }]
      : []),
    ...(canDelete
      ? [{
          label: 'Delete scan',
          icon: <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />,
          danger: true,
          disabled: isDeleting,
          onSelect: () => onDeleteScan(scan.scanId, scan.domain),
        }]
      : []),
  ];
  return (
    <>
      <Link
        href={`/dashboard/scans/${scan.scanId}`}
        className={getButtonClassName('secondary', 'sm')}
      >
        <FileText className="h-3.5 w-3.5" aria-hidden="true" />
        <span>View Report</span>
      </Link>
      {scan.status === 'COMPLETE' ? (
        <Link
          href={`/dashboard/fix-wizard/${scan.scanId}`}
          className={getButtonClassName('secondary', 'sm')}
        >
          <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Fix Wizard</span>
        </Link>
      ) : (
        <span
          aria-disabled="true"
          title="Fix Wizard is available once the scan has completed."
          className={`${getButtonClassName('secondary', 'sm')} cursor-not-allowed opacity-50`}
        >
          <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Fix Wizard</span>
        </span>
      )}
      <RowMenu label={`More actions for ${scan.domain}`} items={menuItems} />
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
      className="h-5 w-5 shrink-0 cursor-pointer rounded border-outline accent-primary disabled:cursor-not-allowed disabled:opacity-40"
    />
  );
}

function ScansHistoryContent({ userId }: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const { activeWorkspace } = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id ?? '';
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
      workspaceId,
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
    queryKey: ['domains', userId, workspaceId],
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
  // "Link to domain" matches against the first 100 managed domains only.
  const domainsTruncated = (domainsQuery.data?.total ?? 0) > domains.length;

  let scansErrorMessage: string | null = null;
  if (scansQuery.error) {
    scansErrorMessage =
      scansQuery.error instanceof Error ? scansQuery.error.message : 'Unable to load scan history.';
  }
  const hasScanFilters = Boolean(domainFilter || statusFilter || gradeFilter);
  const activeCompareDomain = selectedScans[0]?.domain.toLowerCase() ?? null;
  const scanColumns: DataTableColumn<ScanHistoryItem>[] = [
    {
      id: 'select',
      header: 'Select',
      cell: (scan) => {
        const isSelected = selectedScans.some((s) => s.scanId === scan.scanId);
        const differentDomain =
          activeCompareDomain !== null && scan.domain.toLowerCase() !== activeCompareDomain;
        const limitReached = selectedScans.length >= 2 && !isSelected;
        return (
          <ScanSelectBox
            scan={scan}
            isSelected={isSelected}
            selectionDisabled={differentDomain || limitReached}
            onToggleSelect={handleToggleSelectScan}
          />
        );
      },
    },
    { id: 'domain', header: 'Domain', primary: true, className: 'min-w-[10rem]', cell: (scan) => <ScanDomainCell scan={scan} /> },
    { id: 'score', header: 'Score / Grade', cell: (scan) => <ScoreCell score={scan.scoreTotal} grade={scan.grade} /> },
    { id: 'status', header: 'Status', cell: (scan) => <StatusBadge status={scan.status} /> },
    { id: 'date', header: 'Date', align: 'right', cell: (scan) => <DateCell value={scan.createdAt} /> },
    {
      id: 'actions',
      header: 'Actions',
      align: 'right',
      emptyText: null,
      cell: (scan) => (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <ScanActions
            scan={scan}
            matchedDomain={getMatchingManagedDomain(scan, domains)}
            isLinking={linkDomainMutation.isPending}
            isDeleting={deleteScanMutation.isPending}
            onLinkDomain={(scanId, domainId) => linkDomainMutation.mutate({ scanId, domainId })}
            onDeleteScan={(scanId, domain) => setPendingDeleteScan({ scanId, domain })}
          />
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <PageHeader
        title="Scan History & Comparison"
        description="Filter claimed and monitored scans, open full audit reports, or select two scans for the same domain to compare deltas."
      />
        <Link href="/dashboard" className={getButtonClassName('secondary', 'sm')}>
          <Radar className="h-4 w-4" aria-hidden="true" />
          <span>Quick Scan on Overview</span>
        </Link>
      </div>

      <ViewerWorkspaceNotice
        variant="inline"
        hint="claim scans or link them to a domain"
      />

      {domainsTruncated && (
        <Alert variant="warning">
          Only your first {domains.length} of {domainsQuery.data?.total} managed
          domains are checked for the &quot;Link to domain&quot; action, so it
          may be missing for scans of other domains.
        </Alert>
      )}

      {claimErr && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-body-sm text-on-error-container"
        >
          {claimErr}
        </div>
      )}
      {claimMsg && (
        <output className="flex items-center gap-2 rounded-lg border border-pass/30 bg-pass-container p-3 text-body-sm text-on-pass-container">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{claimMsg}</span>
        </output>
      )}

      <Card className="overflow-hidden" padding="none">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-subtle px-5 py-4">
          <h2 className="text-h3 font-semibold text-on-surface">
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
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-subtle bg-primary-container/60 px-5 py-2.5 text-body-sm">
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

        <DataTable
          caption="Saved scan history"
          columns={scanColumns}
          rows={scans}
          getRowKey={(scan) => scan.scanId}
          isLoading={scansQuery.isLoading}
          error={scansErrorMessage}
          onRetry={() => void scansQuery.refetch()}
          loadingLabel="Loading scan history"
          emptyTitle={
            hasScanFilters ? 'No scans match your current filters' : 'No scans yet'
          }
          emptyDescription={
            hasScanFilters
              ? 'Try clearing a filter to see more of your history.'
              : 'Scans you run on your managed domains appear here.'
          }
          emptyAction={
            hasScanFilters ? undefined : (
              <Link href="/dashboard/domains" className={getButtonClassName('secondary', 'sm')}>
                Go to managed domains
              </Link>
            )
          }
          rowClassName={(scan) =>
            selectedScans.some((s) => s.scanId === scan.scanId) ? 'bg-primary-container/30' : undefined
          }
        />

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
