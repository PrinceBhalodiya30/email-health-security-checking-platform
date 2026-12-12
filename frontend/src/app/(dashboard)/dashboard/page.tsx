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
import { Button, getButtonClassName } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PaginatedResponse } from '@/components/ui/pagination';
import { useCreateUserScanMutation } from '@/features/scanner/hooks/use-public-scan';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { apiRequest } from '@/lib/api/client';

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

// Scan job status is not a security verdict; show it as-is (the grade conveys security).
function getScanStatusBadge(status: string): string {
  return status;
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
          {getAverageScoreValue(domainIsLoading, averageScore)}
        </p>
        <p className="mt-1 text-[12px] text-on-surface-subtle">
          {domainHasError
            ? 'Unable to load domain scores'
            : `Across ${scoredScanCount} scored domain${scoredScanCount === 1 ? '' : 's'} (current scores)`}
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
          {getMetricValue(alertsIsLoading, alertsHaveError, alertCount ?? null)}
        </p>
        <p className="mt-1 text-[12px] text-on-surface-subtle">
          {alertsHaveError
            ? 'Unable to load alerts'
            : 'From continuous monitoring'}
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

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-[24px] font-bold sm:text-[28px] text-on-surface">
            Workspace Overview
          </h1>
          <p className="mt-1 text-[14px] text-on-surface-subtle">
            Quick domain scanning and email security posture summary for your
            account.
          </p>
        </div>
        <div className="flex w-full flex-col gap-2.5 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
          {isViewer ? (
            <span className="inline-flex items-center rounded-full border border-outline-subtle bg-surface px-3 py-1 text-[12px] font-medium text-on-surface-muted">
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
                <input
                  id="workspace-quick-scan-domain"
                  type="text"
                  required
                  value={quickDomain}
                  onChange={(e) => {
                    setQuickDomain(e.target.value);
                    if (quickScanErr) setQuickScanErr(null);
                  }}
                  placeholder="Scan a domain (e.g. mystore.com)"
                  className="w-full rounded-lg border border-outline bg-surface px-3 py-1.5 font-mono text-[13px] text-on-surface focus:border-primary focus:outline-none sm:w-60"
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
          <h2 className="text-[16px] font-semibold text-on-surface">
            Urgent fixes
          </h2>
          <p className="text-[12px] text-on-surface-muted">
            Highest-severity findings from the latest scan of each domain.
          </p>
          {domainsQuery.isLoading && (
            <p className="mt-4 text-[13px] text-on-surface-muted">
              Loading urgent fixes...
            </p>
          )}
          {domainsQuery.error && (
            <p role="alert" className="mt-4 text-[13px] text-error">
              Unable to load urgent fixes.
            </p>
          )}
          {!domainsQuery.isLoading &&
            !domainsQuery.error &&
            urgentFixes.length === 0 && (
              <p className="mt-4 text-[13px] text-on-surface-muted">
                No urgent fixes right now. Nothing high or critical was found in
                the latest scans.
              </p>
            )}
          {urgentFixes.length > 0 && (
            <ul className="mt-3 divide-y divide-outline-subtle">
              {urgentFixes.map((fix) => (
                <li
                  key={`${fix.domainId}-${fix.title}`}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[13px]"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-on-surface">{fix.title}</p>
                    <p className="font-mono text-[12px] text-on-surface-muted">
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
          <h2 className="text-[16px] font-semibold text-on-surface">
            Score trend
          </h2>
          <p className="text-[12px] text-on-surface-muted">
            Average of your domains across their recent scans.
          </p>
          <div className="mt-4 text-primary">
            {domainsQuery.isLoading ? (
              <span className="text-[13px] text-on-surface-muted">Loading...</span>
            ) : aggregate.length >= 2 ? (
              <ScoreSparkline
                scores={aggregate}
                width={220}
                height={64}
                label="Average score trend"
              />
            ) : (
              <p className="text-[13px] text-on-surface-muted">
                Not enough scan history yet. Run at least two scans to see a trend.
              </p>
            )}
          </div>
        </Card>
      </div>

      {/* Domain list with search / sort / filter */}
      <Card className="p-0 overflow-hidden">
        <div className="space-y-3 border-b border-outline-subtle px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[16px] font-semibold text-on-surface">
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
        <div className="overflow-x-auto">
          <table className="responsive-table w-full text-left text-[13px]">
            <thead className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase text-on-surface-muted">
              <tr>
                <th className="px-3 py-3 sm:px-5">Domain</th>
                <th className="px-3 py-3 sm:px-5">Verification</th>
                <th className="px-3 py-3 sm:px-5">Score / Grade</th>
                <th className="px-3 py-3 sm:px-5">Trend</th>
                <th className="px-3 py-3 sm:px-5 text-right">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-subtle">
              {domainsQuery.isLoading && (
                <tr>
                  <td colSpan={5} className="px-3 py-8 sm:px-5 text-center text-on-surface-muted">
                    Loading domains...
                  </td>
                </tr>
              )}
              {domainsQuery.error && (
                <tr>
                  <td colSpan={5} className="px-3 py-8 sm:px-5 text-center text-error">
                    {domainsQuery.error instanceof Error
                      ? domainsQuery.error.message
                      : 'Unable to load domains.'}
                  </td>
                </tr>
              )}
              {!domainsQuery.isLoading &&
                !domainsQuery.error &&
                domains.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-8 sm:px-5 text-center text-on-surface-muted">
                      No managed domains yet. Add one from Manage Domains.
                    </td>
                  </tr>
                )}
              {!domainsQuery.isLoading &&
                !domainsQuery.error &&
                domains.length > 0 &&
                visibleDomains.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-8 sm:px-5 text-center text-on-surface-muted">
                      <p className="font-medium text-on-surface">
                        No domains match your filters.
                      </p>
                      <button
                        type="button"
                        onClick={() => setFilters(DEFAULT_DOMAIN_FILTERS)}
                        className="mt-2 text-[13px] font-medium text-primary hover:underline"
                      >
                        Clear search and filters
                      </button>
                    </td>
                  </tr>
                )}
              {visibleDomains.map((dom) => (
                <tr key={dom.id} className="hover:bg-surface-subtle/60">
                  <td className="px-3 py-3 sm:px-5 font-mono font-semibold text-on-surface">
                    {dom.name}
                  </td>
                  <td className="px-3 py-3 sm:px-5">
                    <StatusBadge status={dom.isVerified ? 'PASS' : 'WARN'} />
                    <span className="ml-2 text-[12px] text-on-surface-subtle">
                      {dom.isVerified ? 'Verified' : 'Not verified'}
                    </span>
                  </td>
                  <td className="px-3 py-3 sm:px-5 font-mono text-[12px] tabular-nums">
                    {dom.currentScore !== null
                      ? `${dom.currentScore}/100 (${dom.currentGrade ?? '—'})`
                      : '—'}
                  </td>
                  <td className="px-3 py-3 sm:px-5 text-primary">
                    <ScoreSparkline
                      scores={(dom.scoreTrend ?? []).map((p) => p.score)}
                    />
                  </td>
                  <td className="px-3 py-3 sm:px-5 text-right">
                    <Link
                      href={`/dashboard/domains/${dom.id}`}
                      className={getButtonClassName('secondary', 'sm')}
                    >
                      <span>{dom.isVerified ? 'Monitoring & Details' : 'Verify Ownership'}</span>
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Recent Scans Preview */}
      <Card className="p-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-subtle px-5 py-4">
          <div>
            <h2 className="text-[16px] font-semibold text-on-surface">
              Recent Scans
            </h2>
            <p className="text-[12px] text-on-surface-muted">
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

        <div className="min-[1100px]:hidden">
          {recentScansQuery.isLoading && (
            <p className="px-4 py-8 text-center text-on-surface-muted">
              Loading recent scans...
            </p>
          )}
          {recentScansQuery.error && (
            <p className="px-4 py-8 text-center text-error">
              {recentScansQuery.error instanceof Error
                ? recentScansQuery.error.message
                : 'Unable to load recent scans.'}
            </p>
          )}
          {!recentScansQuery.isLoading &&
            !recentScansQuery.error &&
            recentScans.length === 0 && (
              <p className="px-4 py-8 text-center text-on-surface-muted">
                No claimed scans yet. Run a scan above to get started.
              </p>
            )}
          {!recentScansQuery.isLoading && !recentScansQuery.error && (
            <ul className="divide-y divide-outline-subtle">
              {recentScans.map((scan) => (
                <li key={scan.scanId} className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <span className="min-w-0 break-all font-mono text-[13px] font-semibold text-on-surface">
                      {scan.domain}
                    </span>
                    <span className="shrink-0 font-mono text-[13px] font-semibold tabular-nums text-on-surface">
                      {scan.scoreTotal !== null
                        ? `${scan.scoreTotal}/100 (${scan.grade ?? '—'})`
                        : '—'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <StatusBadge status={getScanStatusBadge(scan.status)} />
                    <span className="text-[12px] text-on-surface-muted">
                      {new Date(scan.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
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
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="hidden overflow-x-auto min-[1100px]:block">
          <table className="fit-table w-full text-left text-[13px]">
            <thead className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase text-on-surface-muted">
              <tr>
                <th className="px-3 py-3 sm:px-5">Domain</th>
                <th className="px-3 py-3 sm:px-5">Score / Grade</th>
                <th className="px-3 py-3 sm:px-5">Status</th>
                <th className="px-3 py-3 sm:px-5">Date</th>
                <th className="px-3 py-3 sm:px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-subtle">
              {recentScansQuery.isLoading && (
                <tr>
                  <td
                    colSpan={5}
                    className="px-3 py-8 sm:px-5 text-center text-on-surface-muted"
                  >
                    Loading recent scans...
                  </td>
                </tr>
              )}
              {recentScansQuery.error && (
                <tr>
                  <td colSpan={5} className="px-3 py-8 sm:px-5 text-center text-error">
                    {recentScansQuery.error instanceof Error
                      ? recentScansQuery.error.message
                      : 'Unable to load recent scans.'}
                  </td>
                </tr>
              )}
              {!recentScansQuery.isLoading &&
                !recentScansQuery.error &&
                recentScans.length === 0 && (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-3 py-8 sm:px-5 text-center text-on-surface-muted"
                    >
                      No claimed scans yet. Run a scan above to get started.
                    </td>
                  </tr>
                )}
              {!recentScansQuery.isLoading &&
                !recentScansQuery.error &&
                recentScans.map((scan) => (
                  <tr key={scan.scanId} className="hover:bg-surface-subtle/60">
                    <td className="px-3 py-3.5 sm:px-5 font-mono font-semibold text-on-surface">
                      {scan.domain}
                    </td>
                    <td className="px-3 py-3.5 sm:px-5">
                      {scan.scoreTotal !== null ? (
                        <span className="font-mono font-semibold">
                          {scan.scoreTotal}/100 ({scan.grade ?? '—'})
                        </span>
                      ) : (
                        <span className="text-on-surface-muted">—</span>
                      )}
                    </td>
                    <td className="px-3 py-3.5 sm:px-5">
                      <StatusBadge status={getScanStatusBadge(scan.status)} />
                    </td>
                    <td className="px-3 py-3.5 sm:px-5 text-on-surface-muted">
                      {new Date(scan.createdAt).toLocaleString()}
                    </td>
                    <td className="px-3 py-3.5 sm:px-5 text-right">
                      <div className="inline-flex flex-wrap items-center justify-end gap-2">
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
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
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
