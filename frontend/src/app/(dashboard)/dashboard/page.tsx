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
import { useState, type SyntheticEvent } from 'react';
import { DashboardShell } from '@/components/layout/dashboard-shell';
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

function getScanStatusBadge(status: string): string {
  if (status === 'COMPLETE') return 'PASS';
  if (status === 'PARTIAL') return 'WARN';
  return 'FAIL';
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
            : `Across ${scoredScanCount} recent scored scan(s)`}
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

  const recentScans = recentScansQuery.data?.items ?? [];
  const domains = domainsQuery.data?.items ?? [];
  const verifiedDomains = domains.filter((d) => d.isVerified).length;
  const scoredScans = recentScans.filter((s) => typeof s.scoreTotal === 'number');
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
        scoredScanCount={scoredScans.length}
        scanCount={recentScansQuery.data?.total}
        scansIsLoading={recentScansQuery.isLoading}
        scansHaveError={Boolean(recentScansQuery.error)}
        alertCount={alertsQuery.data?.total}
        alertsIsLoading={alertsQuery.isLoading}
        alertsHaveError={Boolean(alertsQuery.error)}
      />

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

        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase text-on-surface-muted">
              <tr>
                <th className="px-5 py-3">Domain</th>
                <th className="px-5 py-3">Score / Grade</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Date</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-subtle">
              {recentScansQuery.isLoading && (
                <tr>
                  <td
                    colSpan={5}
                    className="px-5 py-8 text-center text-on-surface-muted"
                  >
                    Loading recent scans...
                  </td>
                </tr>
              )}
              {recentScansQuery.error && (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-error">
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
                      className="px-5 py-8 text-center text-on-surface-muted"
                    >
                      No claimed scans yet. Run a scan above to get started.
                    </td>
                  </tr>
                )}
              {!recentScansQuery.isLoading &&
                !recentScansQuery.error &&
                recentScans.map((scan) => (
                  <tr key={scan.scanId} className="hover:bg-surface-subtle/60">
                    <td className="px-5 py-3.5 font-mono font-semibold text-on-surface">
                      {scan.domain}
                    </td>
                    <td className="px-5 py-3.5">
                      {scan.scoreTotal !== null ? (
                        <span className="font-mono font-semibold">
                          {scan.scoreTotal}/100 ({scan.grade ?? '—'})
                        </span>
                      ) : (
                        <span className="text-on-surface-muted">—</span>
                      )}
                    </td>
                    <td className="px-5 py-3.5">
                      <StatusBadge status={getScanStatusBadge(scan.status)} />
                    </td>
                    <td className="px-5 py-3.5 text-on-surface-muted">
                      {new Date(scan.createdAt).toLocaleString()}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="inline-flex items-center gap-2">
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
  return (
    <DashboardShell>
      {({ user }) => <DashboardOverviewContent userId={user.id} />}
    </DashboardShell>
  );
}
