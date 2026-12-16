'use client';

import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  FileText,
  Radar,
  Wrench,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Suspense, useMemo, useState, type SyntheticEvent } from 'react';
import { DomainFilterBar } from '@/features/domains/domain-filter-bar';
import {
  DEFAULT_DOMAIN_FILTERS,
  aggregateTrend,
  averageDomainScore,
  collectUrgentFixes,
  filterAndSortDomains,
  type UrgentFindingSummary,
} from '@/features/domains/domain-list-utils';
import { ScoreSparkline } from '@/features/domains/score-sparkline';
import { useDomainFilters } from '@/features/domains/use-domain-filters';
import {
  LIST_POLL_MS,
  LIVE_QUERY_OPTIONS,
  scansListRefetchInterval,
} from '@/features/live/polling';
import { useUnreadAlertCount } from '@/features/notifications/use-unread-alerts';
import { useCurrentUser } from '@/features/auth/current-user';
import { StatusBadge } from '@/components/ui/badge';
import { PageHeader } from '@/components/ui/page-header';
import { ServiceOptionsCard } from '@/features/billing/components/service-options-card';
import { OnboardingChecklist } from '@/features/domains/onboarding-checklist';
import { Button, getButtonClassName } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { Card } from '@/components/ui/card';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { DateCell, ScoreCell } from '@/components/ui/table-cells';
import { EmptyState } from '@/components/ui/empty-state';
import { SkeletonRows } from '@/components/ui/skeleton';
import { PaginatedResponse } from '@/components/ui/pagination';
import { useCreateUserScanMutation } from '@/features/scanner/hooks/use-public-scan';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { apiRequest } from '@/lib/api/client';
import { Input } from '@/components/ui/field';

interface ScanHistoryItem {
  scanId: string;
  domain: string;
  domainId: string | null;
  source?: string;
  status: string;
  scoreTotal: number | null;
  grade: string | null;
  createdAt: string;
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
  currentScore: number | null;
  currentGrade: string | null;
  scoreTrend?: Array<{ score: number; scannedAt: string }>;
  urgentFixes?: number;
  urgentFindings?: UrgentFindingSummary[];
}

function queryErrorMessage(error: unknown, fallback: string): string | null {
  if (!error) return null;
  return error instanceof Error ? error.message : fallback;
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
    <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
      <Card>
        <p className="text-caption font-semibold uppercase text-on-surface-muted">
          Managed Domains
        </p>
        <p className="mt-2 text-[28px] font-bold text-on-surface">
          {getMetricValue(domainIsLoading, domainHasError, domainCount ?? null)}
        </p>
        <p className="mt-1 min-h-[2.5rem] text-caption text-on-surface-subtle">
          {domainHasError
            ? 'Unable to load domains'
            : `${verifiedDomainCount} DNS-verified`}
        </p>
      </Card>
      <Card>
        <p className="text-caption font-semibold uppercase text-on-surface-muted">
          Avg Health Score
        </p>
        <p className="mt-2 text-[28px] font-bold text-on-surface">
          {getAverageScoreValue(domainIsLoading, averageScore)}
        </p>
        <p className="mt-1 min-h-[2.5rem] text-caption text-on-surface-subtle">
          {domainHasError
            ? 'Unable to load domain scores'
            : `Across ${scoredScanCount} scored domain${scoredScanCount === 1 ? '' : 's'}`}
        </p>
      </Card>
      <Card>
        <p className="text-caption font-semibold uppercase text-on-surface-muted">
          Claimed Scans
        </p>
        <p className="mt-2 text-[28px] font-bold text-on-surface">
          {getMetricValue(scansIsLoading, scansHaveError, scanCount ?? null)}
        </p>
        <p className="mt-1 min-h-[2.5rem] text-caption text-on-surface-subtle">
          {scansHaveError
            ? 'Unable to load scan count'
            : 'Saved to your account'}
        </p>
      </Card>
      <Card>
        <p className="text-caption font-semibold uppercase text-on-surface-muted">
          Pending Alerts
        </p>
        <p className="mt-2 text-[28px] font-bold text-on-surface">
          {getMetricValue(alertsIsLoading, alertsHaveError, alertCount ?? null)}
        </p>
        <p className="mt-1 min-h-[2.5rem] text-caption text-on-surface-subtle">
          {alertsHaveError
            ? 'Unable to load alerts'
            : 'From protected domains'}
        </p>
      </Card>
    </div>
  );
}

function DashboardOverviewContent({ userId }: Readonly<{ userId: string }>) {
  const router = useRouter();
  const { isViewer, activeWorkspace } = useActiveWorkspace();
  const [quickDomain, setQuickDomain] = useState('');
  const [quickScanErr, setQuickScanErr] = useState<string | null>(null);
  const userScanMutation = useCreateUserScanMutation(userId);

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

  const recentScansQuery = useQuery({
    queryKey: ['scans', userId, 'recent-overview'],
    queryFn: () => apiRequest<ScanHistoryResponse>('/scans?page=1&limit=5'),
    refetchInterval: (query) =>
      scansListRefetchInterval(query.state.data?.items) || LIST_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });

  const domainsQuery = useQuery({
    queryKey: ['domains', userId],
    queryFn: () =>
      apiRequest<PaginatedResponse<ManagedDomainSummary>>(
        '/domains?page=1&limit=100',
      ),
    refetchInterval: LIST_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });

  const alertsQuery = useUnreadAlertCount(userId);
  const [filters, setFilters] = useDomainFilters();

  const recentScans = recentScansQuery.data?.items ?? [];
  const domains = useMemo(
    () => domainsQuery.data?.items ?? [],
    [domainsQuery.data],
  );
  const verifiedDomains = domains.filter((d) => d.isVerified).length;
  const { average: avgScore, scoredCount } = averageDomainScore(domains);
  const visibleDomains = useMemo(
    () => filterAndSortDomains(domains, filters),
    [domains, filters],
  );
  const urgentFixes = useMemo(() => collectUrgentFixes(domains), [domains]);
  const aggregate = useMemo(() => aggregateTrend(domains), [domains]);

  const domainColumns: DataTableColumn<ManagedDomainSummary>[] = [
    {
      id: 'domain',
      header: 'Domain',
      primary: true,
      className: 'break-all font-mono font-semibold text-on-surface',
      cell: (dom) => dom.name,
    },
    {
      id: 'verification',
      header: 'Verification',
      cell: (dom) => (
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={dom.isVerified ? 'PASS' : 'WARN'} />
          <span className="text-caption text-on-surface-subtle">
            {dom.isVerified ? 'Verified' : 'Not verified'}
          </span>
        </div>
      ),
    },
    {
      id: 'score',
      header: 'Score / Grade',
      cell: (dom) => <ScoreCell score={dom.currentScore} grade={dom.currentGrade} />,
    },
    {
      id: 'trend',
      header: 'Trend',
      className: 'text-primary',
      cell: (dom) => (
        <ScoreSparkline scores={(dom.scoreTrend ?? []).map((p) => p.score)} />
      ),
    },
    {
      id: 'details',
      header: 'Details',
      align: 'right',
      cell: (dom) => (
        <Link
          href={`/dashboard/domains/${dom.id}`}
          className={getButtonClassName('secondary', 'sm')}
        >
          <span>{dom.isVerified ? 'Monitoring & Details' : 'Verify Ownership'}</span>
        </Link>
      ),
    },
  ];

  const scanColumns: DataTableColumn<ScanHistoryItem>[] = [
    {
      id: 'domain',
      header: 'Domain',
      primary: true,
      className: 'break-all font-mono font-semibold text-on-surface',
      cell: (scan) => scan.domain,
    },
    {
      id: 'score',
      header: 'Score / Grade',
      cell: (scan) => <ScoreCell score={scan.scoreTotal} grade={scan.grade} />,
    },
    { id: 'status', header: 'Status', cell: (scan) => <StatusBadge status={scan.status} /> },
    {
      id: 'date',
      header: 'Date',
      cell: (scan) => <DateCell value={scan.createdAt} />,
    },
    {
      id: 'actions',
      header: 'Actions',
      align: 'right',
      cell: (scan) => (
        <div className="flex flex-wrap items-center justify-end gap-2">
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
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 xl:flex-row xl:items-center">
        <PageHeader
          title="Workspace overview"
          description="Your domains' email security posture, urgent fixes and recent scans."
        />
        <div className="flex w-full flex-col gap-2.5 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
          {isViewer ? (
            <span className="inline-flex items-center rounded-full border border-outline-subtle bg-surface px-3 py-1 text-caption font-medium text-on-surface-muted">
              View-only access in {activeWorkspace?.name ?? 'workspace'}
            </span>
          ) : (
            <>
              <form
                onSubmit={(event) => {
                  void handleQuickScanSubmit(event);
                }}
                className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center"
              >
                <label htmlFor="workspace-quick-scan-domain" className="sr-only">
                  Scan domain in workspace
                </label>
                <Input
                  id="workspace-quick-scan-domain"
                  type="text"
                  required
                  value={quickDomain}
                  onChange={(e) => {
                    setQuickDomain(e.target.value);
                    if (quickScanErr) setQuickScanErr(null);
                  }}
                  placeholder="Scan a domain (e.g. mystore.com)"
                  className="w-full rounded-lg border border-outline bg-surface px-3 py-1.5 font-mono text-body-sm text-on-surface focus:border-primary focus:outline-none sm:w-72 xl:w-80"
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={userScanMutation.isPending}
                  className="w-full sm:w-auto"
                >
                  <Radar className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {userScanMutation.isPending ? 'Starting...' : 'Run Scan'}
                  </span>
                </Button>
              </form>
              <Link
                href="/dashboard/domains"
                className={getButtonClassName('secondary', 'sm', 'w-full sm:w-auto')}
              >
                Manage Domains
              </Link>
            </>
          )}
        </div>
      </div>

      {quickScanErr && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-body-sm text-on-error-container"
        >
          {quickScanErr}
        </div>
      )}

      {!domainsQuery.isLoading && !domainsQuery.error && !recentScansQuery.isLoading && !recentScansQuery.error && (
        <OnboardingChecklist
          domainCount={domainsQuery.data?.total ?? 0}
          verifiedDomainCount={verifiedDomains}
          scanCount={recentScansQuery.data?.total ?? 0}
          canManage={!isViewer}
        />
      )}

      <ServiceOptionsCard />

      {/* KPI Row */}
      <DashboardKpiCards
        domainCount={domainsQuery.data?.total}
        verifiedDomainCount={verifiedDomains}
        domainIsLoading={domainsQuery.isLoading}
        domainHasError={Boolean(domainsQuery.error)}
        averageScore={avgScore}
        scoredScanCount={scoredCount}
        scanCount={recentScansQuery.data?.total}
        scansIsLoading={recentScansQuery.isLoading}
        scansHaveError={Boolean(recentScansQuery.error)}
        alertCount={alertsQuery.data?.unreadCount}
        alertsIsLoading={alertsQuery.isLoading}
        alertsHaveError={Boolean(alertsQuery.error)}
      />

      {/* Urgent fixes + trend */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <h2 className="text-h3 font-semibold text-on-surface">
            Urgent fixes
          </h2>
          <p className="text-caption text-on-surface-muted">
            Highest-severity findings from the latest scan of each domain.
          </p>
          {domainsQuery.isLoading && (
            <div className="mt-4">
              <SkeletonRows rows={2} label="Loading urgent fixes" />
            </div>
          )}
          {domainsQuery.error && (
            <Alert variant="error" className="mt-4">
              Unable to load urgent fixes.
            </Alert>
          )}
          {!domainsQuery.isLoading &&
            !domainsQuery.error &&
            urgentFixes.length === 0 && (
              <EmptyState
                className="py-6"
                title="No urgent fixes right now"
                description="Nothing high or critical was found in the latest scans."
              />
            )}
          {urgentFixes.length > 0 && (
            <ul className="mt-3 divide-y divide-outline-subtle">
              {urgentFixes.map((fix) => (
                <li
                  key={`${fix.domainId}-${fix.title}`}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-body-sm"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-on-surface">{fix.title}</p>
                    <p className="font-mono text-caption text-on-surface-muted">
                      {fix.domainName}
                      {fix.severity ? ` · ${fix.severity}` : ''}
                    </p>
                  </div>
                  <Link
                    href={`/dashboard/domains/${fix.domainId}`}
                    className={getButtonClassName('secondary', 'sm')}
                  >
                    <span>Open domain</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <h2 className="text-h3 font-semibold text-on-surface">
            Score trend
          </h2>
          <p className="text-caption text-on-surface-muted">
            Average of your domains across their recent scans.
          </p>
          <div className="mt-4 text-primary">
            {domainsQuery.isLoading ? (
              <SkeletonRows rows={1} label="Loading score trend" />
            ) : aggregate.length >= 2 ? (
              <ScoreSparkline
                scores={aggregate}
                fluid
                height={96}
                label="Average score trend"
              />
            ) : (
              <p className="text-body-sm text-on-surface-muted">
                Not enough scan history yet. Run at least two scans to see a trend.
              </p>
            )}
          </div>
        </Card>
      </div>

      {/* Domain list with search / sort / filter */}
      <Card className="overflow-hidden" padding="none">
        <div className="space-y-3 border-b border-outline-subtle px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-h3 font-semibold text-on-surface">
              Your domains
            </h2>
            <Link
              href="/dashboard/domains"
              className={getButtonClassName('secondary', 'sm')}
            >
              <span>Manage Domains</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
          <DomainFilterBar
            idPrefix="overview-domains"
            filters={filters}
            onChange={setFilters}
            resultCount={visibleDomains.length}
            totalCount={domains.length}
          />
        </div>
        <DataTable
          caption="Your domains"
          columns={domainColumns}
          rows={visibleDomains}
          getRowKey={(dom) => dom.id}
          isLoading={domainsQuery.isLoading}
          error={queryErrorMessage(domainsQuery.error, 'Unable to load domains.')}
          onRetry={() => void domainsQuery.refetch()}
          loadingLabel="Loading domains"
          emptyTitle={
            domains.length === 0
              ? 'No managed domains yet'
              : 'No domains match your filters.'
          }
          emptyDescription={
            domains.length === 0 ? 'Add one from Manage Domains.' : undefined
          }
          emptyAction={
            domains.length === 0 ? (
              !isViewer && (
                <Link
                  href="/dashboard/domains"
                  className={getButtonClassName('secondary', 'sm')}
                >
                  Add a domain
                </Link>
              )
            ) : (
              <button
                type="button"
                onClick={() => setFilters(DEFAULT_DOMAIN_FILTERS)}
                className="text-body-sm font-medium text-primary hover:underline"
              >
                Clear search and filters
              </button>
            )
          }
        />
      </Card>

      {/* Recent Scans Preview */}
      <Card className="overflow-hidden" padding="none">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-subtle px-5 py-4">
          <div>
            <h2 className="text-h3 font-semibold text-on-surface">
              Recent Scans
            </h2>
            <p className="text-caption text-on-surface-muted">
              Latest 5 scans across your workspace.
            </p>
          </div>
          <Link
            href="/dashboard/scans"
            className={getButtonClassName('secondary', 'sm')}
          >
            <span>View All &amp; Compare Scans</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>

        <DataTable
          caption="Recent scans"
          columns={scanColumns}
          rows={recentScans}
          getRowKey={(scan) => scan.scanId}
          isLoading={recentScansQuery.isLoading}
          error={queryErrorMessage(recentScansQuery.error, 'Unable to load recent scans.')}
          onRetry={() => void recentScansQuery.refetch()}
          loadingLabel="Loading recent scans"
          emptyTitle="No claimed scans yet"
          emptyDescription="Run a scan above to get started."
          emptyAction={
            isViewer ? undefined : (
              <Link
                href="/dashboard/domains"
                className={getButtonClassName('secondary', 'sm')}
              >
                Add a domain to scan
              </Link>
            )
          }
        />
      </Card>
    </div>
  );
}

export default function DashboardOverviewPage() {
  const user = useCurrentUser();
  return (
    <Suspense fallback={null}>
      <DashboardOverviewContent userId={user.id} />
    </Suspense>
  );
}
