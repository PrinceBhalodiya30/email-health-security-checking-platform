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
import { useRouter } from 'next/navigation';
import { useEffect, useState, type SyntheticEvent } from 'react';
import { DashboardShell } from '@/components/layout/dashboard-shell';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ClearFiltersButton } from '@/components/ui/clear-filters-button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Pagination, PaginatedResponse } from '@/components/ui/pagination';
import { useToast } from '@/components/ui/toast';
import { ScanComparisonDrawer } from '@/features/scanner/components/scan-comparison-drawer';
import { useCreateUserScanMutation } from '@/features/scanner/hooks/use-public-scan';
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

interface AlertsSummary {
  total: number;
}

function getMetricValue(
  isLoading: boolean,
  hasError: boolean,
  value: number | string | null,
): number | string {
  if (isLoading) return '...';
  if (hasError || value === null) return '—';
  return value;
}

function getAverageScoreValue(
  isLoading: boolean,
  averageScore: number | null,
): string {
  if (isLoading) return '...';
  if (averageScore === null) return '—';
  return `${averageScore}/100`;
}

function DashboardKpiCards({
  domainCount,
  verifiedDomainCount,
  domainIsLoading,
  domainHasError,
  averageScore,
  scoredScanCount,
  scanCount,
  scansIsLoading,
  scansHaveError,
  alertCount,
  alertsIsLoading,
  alertsHaveError,
}: Readonly<{
  domainCount: number | undefined;
  verifiedDomainCount: number;
  domainIsLoading: boolean;
  domainHasError: boolean;
  averageScore: number | null;
  scoredScanCount: number;
  scanCount: number | undefined;
  scansIsLoading: boolean;
  scansHaveError: boolean;
  alertCount: number | undefined;
  alertsIsLoading: boolean;
  alertsHaveError: boolean;
}>) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Card>
        <p className="text-[12px] font-semibold uppercase text-on-surface-muted">
          Managed Domains
        </p>
        <p className="mt-2 text-[28px] font-bold text-on-surface">
          {getMetricValue(domainIsLoading, domainHasError, domainCount ?? null)}
        </p>
        <p className="mt-1 text-[12px] text-on-surface-subtle">
          {domainHasError
            ? 'Unable to load domains'
            : `${verifiedDomainCount} DNS-verified`}
        </p>
      </Card>
      <Card>
        <p className="text-[12px] font-semibold uppercase text-on-surface-muted">
          Avg Health Score
        </p>
        <p className="mt-2 text-[28px] font-bold text-on-surface">
          {getAverageScoreValue(scansIsLoading, averageScore)}
        </p>
        <p className="mt-1 text-[12px] text-on-surface-subtle">
          {scansHaveError
            ? 'Unable to load scan scores'
            : `Across ${scoredScanCount} scored scan(s) on this page`}
        </p>
      </Card>
      <Card>
        <p className="text-[12px] font-semibold uppercase text-on-surface-muted">
          Claimed Scans
        </p>
        <p className="mt-2 text-[28px] font-bold text-on-surface">
          {getMetricValue(scansIsLoading, scansHaveError, scanCount ?? null)}
        </p>
        <p className="mt-1 text-[12px] text-on-surface-subtle">
          {scansHaveError
            ? 'Unable to load scan count'
            : 'Saved to your account'}
        </p>
      </Card>
      <Card>
        <p className="text-[12px] font-semibold uppercase text-on-surface-muted">
          Pending Alerts
        </p>
        <p className="mt-2 text-[28px] font-bold text-on-surface">
          {getMetricValue(
            alertsIsLoading,
            alertsHaveError,
            alertCount ?? null,
          )}
        </p>
        {alertsHaveError ? (
          <p className="mt-1 text-[12px] text-error">Unable to load alerts</p>
        ) : (
          <Link
            href="/dashboard/notifications"
            className="mt-1 inline-block text-[12px] font-semibold text-primary hover:underline"
          >
            View alerts →
          </Link>
        )}
      </Card>
    </div>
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
        <Search
          className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-on-surface-muted"
          aria-hidden="true"
        />
        <input
          type="text"
          value={domainFilter}
          onChange={(event) => onDomainFilterChange(event.target.value)}
          placeholder="Filter domain..."
          className="rounded-lg border border-outline bg-surface py-1.5 pl-8 pr-3 text-[13px] text-on-surface focus:border-primary focus:outline-none"
        />
      </div>
      <select
        aria-label="Filter by status"
        value={statusFilter}
        onChange={(event) => onStatusFilterChange(event.target.value)}
        className="rounded-lg border border-outline bg-surface px-2.5 py-1.5 text-[13px] text-on-surface"
      >
        <option value="">All Statuses</option>
        <option value="COMPLETE">COMPLETE</option>
        <option value="PARTIAL">PARTIAL</option>
        <option value="FAILED">FAILED</option>
      </select>
      <select
        aria-label="Filter by grade"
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

function getScanStatusBadge(status: string): string {
  if (status === 'COMPLETE') return 'PASS';
  if (status === 'PARTIAL') return 'WARN';
  return 'FAIL';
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

function ScanHistoryRow({
  scan,
  matchedDomain,
  isSelected,
  selectionDisabled,
  isLinking,
  isDeleting,
  onToggleSelect,
  onLinkDomain,
  onDeleteScan,
}: Readonly<{
  scan: ScanHistoryItem;
  matchedDomain: ManagedDomainSummary | undefined;
  isSelected: boolean;
  selectionDisabled: boolean;
  isLinking: boolean;
  isDeleting: boolean;
  onToggleSelect: (scan: ScanHistoryItem) => void;
  onLinkDomain: (scanId: string, domainId: string) => void;
  onDeleteScan: (scanId: string, domain: string) => void;
}>) {
  return (
    <tr className="hover:bg-surface-subtle/60">
      <td className="px-4 py-3.5">
        <input
          type="checkbox"
          aria-label={`Select scan for ${scan.domain} from ${new Date(scan.createdAt).toLocaleDateString()}`}
          checked={isSelected}
          disabled={selectionDisabled}
          title={
            selectionDisabled
              ? 'Select up to 2 scans of the same domain to compare'
              : 'Select for comparison'
          }
          onChange={() => onToggleSelect(scan)}
          className="h-4 w-4 rounded border-outline accent-primary disabled:cursor-not-allowed disabled:opacity-40"
        />
      </td>
      <td className="px-5 py-3.5 font-mono font-semibold text-on-surface">
        <div className="flex flex-wrap items-center gap-2">
          <span>{scan.domain}</span>
          {scan.source === 'MONITOR' && (
            <span className="rounded bg-surface-muted px-1.5 py-0.5 font-sans text-[10px] font-semibold text-on-surface-muted">
              Monitored
            </span>
          )}
          {scan.domainId && (
            <Link
              href={`/dashboard/domains/${scan.domainId}`}
              className="rounded bg-primary-container px-1.5 py-0.5 font-sans text-[10px] font-semibold text-on-primary-container hover:underline"
            >
              Managed
            </Link>
          )}
        </div>
      </td>
      <td className="px-5 py-3.5 font-mono">
        {scan.scoreTotal !== null
          ? `${scan.scoreTotal}/100 (${scan.grade ?? '—'})`
          : '—'}
      </td>
      <td className="px-5 py-3.5">
        <StatusBadge status={getScanStatusBadge(scan.status)} />
      </td>
      <td className="px-5 py-3.5 text-on-surface-subtle">
        {new Date(scan.createdAt).toLocaleDateString()}
      </td>
      <td className="px-5 py-3.5 text-right">
        <div className="inline-flex items-center gap-2">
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
          <Link href={`/dashboard/scans/${scan.scanId}`}>
            <Button size="sm" variant="secondary">
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              <span>View Report</span>
            </Button>
          </Link>
          <Link href={`/dashboard/fix-wizard/${scan.scanId}`}>
            <Button size="sm" variant="secondary">
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Fix Wizard</span>
            </Button>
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
        </div>
      </td>
    </tr>
  );
}

function ScanHistoryRows({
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
  if (isLoading) {
    return (
      <tr>
        <td colSpan={6} className="px-5 py-10 text-center text-on-surface-muted">
          Loading scan history...
        </td>
      </tr>
    );
  }
  if (error) {
    return (
      <tr>
        <td colSpan={6} className="px-5 py-6 text-center">
          <div
            role="alert"
            className="flex flex-wrap items-center justify-center gap-3 text-[13px] text-error"
          >
            <span>
              {error instanceof Error
                ? error.message
                : 'Unable to load scan history.'}
            </span>
            <Button size="sm" variant="secondary" onClick={onRetry}>
              Retry
            </Button>
          </div>
        </td>
      </tr>
    );
  }
  if (scans.length === 0) {
    return (
      <tr>
        <td colSpan={6} className="px-5 py-10 text-center text-on-surface-muted">
          No claimed scans yet. Run a public scan and claim it above to track
          history here.
        </td>
      </tr>
    );
  }

  const activeDomain = selectedScans[0]?.domain.toLowerCase() ?? null;

  return scans.map((scan) => {
    const isSelected = selectedScans.some((s) => s.scanId === scan.scanId);
    const differentDomain =
      activeDomain !== null && scan.domain.toLowerCase() !== activeDomain;
    const limitReached = selectedScans.length >= 2 && !isSelected;

    return (
      <ScanHistoryRow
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

function DashboardOverviewContent({ userId }: Readonly<{ userId: string }>) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const [quickDomain, setQuickDomain] = useState('');
  const [quickScanErr, setQuickScanErr] = useState<string | null>(null);
  const userScanMutation = useCreateUserScanMutation(userId);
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

  const handleQuickScanSubmit = async (
    event: SyntheticEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    const target = quickDomain.trim();
    if (!target) return;
    setQuickScanErr(null);
    try {
      const res = await userScanMutation.mutateAsync(target);
      router.push(`/scans/${res.scanId}`);
    } catch (err: unknown) {
      setQuickScanErr(
        err instanceof Error ? err.message : 'Unable to start scan.',
      );
    }
  };

  const handleLinkDomain = (scanId: string, domainId: string) => {
    linkDomainMutation.mutate({ scanId, domainId });
  };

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
  });

  const domainsQuery = useQuery({
    queryKey: ['domains', userId],
    queryFn: () =>
      apiRequest<PaginatedResponse<ManagedDomainSummary>>(
        '/domains?page=1&limit=100',
      ),
  });

  const alertsQuery = useQuery({
    queryKey: ['alerts-count', userId],
    queryFn: () =>
      apiRequest<AlertsSummary>('/notifications/alerts?status=PENDING&limit=1'),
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

  const handleDeleteScan = (scanId: string, domain: string) => {
    setPendingDeleteScan({ scanId, domain });
  };

  const handleToggleSelectScan = (scan: ScanHistoryItem) => {
    setSelectedScans((prev) => {
      const exists = prev.some((s) => s.scanId === scan.scanId);
      if (exists) {
        return prev.filter((s) => s.scanId !== scan.scanId);
      }
      if (prev.length >= 2) {
        return prev;
      }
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
  const verifiedDomains = domains.filter((d) => d.isVerified).length;
  const scoredScans = scans.filter((s) => typeof s.scoreTotal === 'number');
  const avgScore =
    scoredScans.length > 0
      ? Math.round(
          scoredScans.reduce((acc, s) => acc + (s.scoreTotal ?? 0), 0) /
            scoredScans.length,
        )
      : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-[28px] font-bold text-on-surface">
            Workspace Overview &amp; Scan History
          </h1>
          <p className="mt-1 text-[14px] text-on-surface-subtle">
            Claimed scans, managed domains, and email security posture for your
            account.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <form
            onSubmit={(event) => {
              void handleQuickScanSubmit(event);
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              required
              aria-label="Scan domain in workspace"
              value={quickDomain}
              onChange={(e) => {
                setQuickDomain(e.target.value);
                if (quickScanErr) setQuickScanErr(null);
              }}
              placeholder="Scan a domain (e.g. mystore.com)"
              className="w-52 rounded-lg border border-outline bg-surface px-3 py-1.5 font-mono text-[13px] text-on-surface focus:border-primary focus:outline-none sm:w-60"
            />
            <Button
              type="submit"
              size="sm"
              disabled={userScanMutation.isPending}
            >
              <Radar className="h-4 w-4" aria-hidden="true" />
              <span>
                {userScanMutation.isPending ? 'Starting...' : 'Run Scan'}
              </span>
            </Button>
          </form>
          <Link href="/dashboard/domains">
            <Button variant="secondary" size="sm">
              Manage Domains
            </Button>
          </Link>
        </div>
      </div>

      {quickScanErr && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
        >
          {quickScanErr}
        </div>
      )}

      {/* KPI Row */}
      <DashboardKpiCards
        domainCount={domainsQuery.data?.total}
        verifiedDomainCount={verifiedDomains}
        domainIsLoading={domainsQuery.isLoading}
        domainHasError={Boolean(domainsQuery.error)}
        averageScore={avgScore}
        scoredScanCount={scoredScans.length}
        scanCount={scansQuery.data?.total}
        scansIsLoading={scansQuery.isLoading}
        scansHaveError={Boolean(scansQuery.error)}
        alertCount={alertsQuery.data?.total}
        alertsIsLoading={alertsQuery.isLoading}
        alertsHaveError={Boolean(alertsQuery.error)}
      />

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

      {/* Scan History Table */}
      <Card className="p-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-subtle px-5 py-4">
          <h2 className="text-[16px] font-semibold text-on-surface">
            Saved Scan History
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

        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase text-on-surface-muted">
              <tr>
                <th className="w-10 px-4 py-3">
                  <span className="sr-only">Select</span>
                </th>
                <th className="px-5 py-3">Domain</th>
                <th className="px-5 py-3">Score / Grade</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Date</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-subtle">
              <ScanHistoryRows
                scans={scans}
                domains={domains}
                selectedScans={selectedScans}
                isLoading={scansQuery.isLoading}
                error={scansQuery.error}
                isLinking={linkDomainMutation.isPending}
                isDeleting={deleteScanMutation.isPending}
                onToggleSelect={handleToggleSelectScan}
                onRetry={() => void scansQuery.refetch()}
                onLinkDomain={handleLinkDomain}
                onDeleteScan={handleDeleteScan}
              />
            </tbody>
          </table>
        </div>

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

export default function DashboardHistoryPage() {
  return (
    <DashboardShell>
      {({ user }) => (
        <DashboardOverviewContent userId={user.id} />
      )}
    </DashboardShell>
  );
}
