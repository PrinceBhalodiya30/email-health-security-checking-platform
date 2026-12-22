'use client';

import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, FileText, Radar, Wrench } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Alert } from '@/components/ui/alert';
import { Card } from '@/components/ui/card';
import { getButtonClassName } from '@/components/ui/button';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { SkeletonRows } from '@/components/ui/skeleton';
import { DateCell, ScoreCell } from '@/components/ui/table-cells';
import { useCurrentUser } from '@/features/auth/current-user';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { apiRequest } from '@/lib/api/client';
import { latestScanPerDomain, type ScanListItem } from '../latest-scans';

/**
 * Fix recommendations are produced per scan, so this page works from each domain's latest finished
 * scan and links into the existing report and Fix Wizard. It adds no new API.
 *
 * Customers come here to fix something, so it leads with the fix: one domain with urgent fixes goes
 * straight to its Fix Wizard, several show just those domains, and none shows the full table.
 */
export function FixRecommendationsPage() {
  const router = useRouter();
  const user = useCurrentUser();
  const { activeWorkspace } = useActiveWorkspace();
  const query = useQuery({
    queryKey: ['scans', user.id, activeWorkspace?.id ?? '', 'fix-recommendations'],
    queryFn: () =>
      apiRequest<{ items: ScanListItem[] }>('/scans?page=1&limit=100'),
    enabled: Boolean(user.id),
  });

  const domainsQuery = useQuery({
    queryKey: ['domains', user.id, 'fix-recommendations-urgent'],
    queryFn: () =>
      apiRequest<{ items: Array<{ id: string; urgentFixes?: number }> }>(
        '/domains?page=1&limit=100',
      ),
    enabled: Boolean(user.id),
  });
  const urgentByDomain = new Map(
    (domainsQuery.data?.items ?? []).map((d) => [d.id, d.urgentFixes ?? 0]),
  );

  const rows = latestScanPerDomain(query.data?.items ?? []);

  // Urgent counts are known only once the domains list has loaded; until then (or if it failed) we
  // cannot tell which domains need fixing, so we fall back to the full table.
  const urgentKnown = Boolean(domainsQuery.data);
  const needFix = urgentKnown
    ? rows.filter((s) => s.domainId !== null && (urgentByDomain.get(s.domainId) ?? 0) > 0)
    : [];
  const soleFix = needFix.length === 1 ? needFix[0] : null;
  const soleFixScanId = soleFix?.scanId ?? null;

  useEffect(() => {
    if (soleFixScanId) router.replace(`/dashboard/fix-wizard/${soleFixScanId}`);
  }, [soleFixScanId, router]);
  const stillLoading = query.isLoading || (domainsQuery.isLoading && rows.length > 0);

  const columns: DataTableColumn<ScanListItem>[] = [
    {
      id: 'domain',
      header: 'Domain',
      primary: true,
      className: 'break-all font-mono font-semibold text-on-surface',
      cell: (s) => s.domain,
    },
    { id: 'score', header: 'Score / Grade', cell: (s) => <ScoreCell score={s.scoreTotal} grade={s.grade} /> },
    {
      id: 'urgent',
      header: 'Urgent fixes',
      cell: (s) => {
        if (!s.domainId || !domainsQuery.data) return null;
        const n = urgentByDomain.get(s.domainId);
        if (n === undefined) return null;
        return n > 0 ? (
          <span className="font-semibold text-error">{n} to fix</span>
        ) : (
          <span className="text-on-surface-muted">None</span>
        );
      },
    },
    { id: 'date', header: 'Last scanned', cell: (s) => <DateCell value={s.completedAt ?? s.createdAt} /> },
    {
      id: 'actions',
      header: 'Actions',
      align: 'right',
      cell: (s) => (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Link href={`/dashboard/scans/${s.scanId}`} className={getButtonClassName('secondary', 'sm')}>
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
            <span>View report</span>
          </Link>
          <Link href={`/dashboard/fix-wizard/${s.scanId}`} className={getButtonClassName('primary', 'sm')}>
            <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Open Fix Wizard</span>
          </Link>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Fix my email"
        description="Step-by-step fixes for the problems found in each domain's latest scan. Scan a domain again after you make changes to see the result."
      />
      {stillLoading || soleFix ? (
        <Card>
          <SkeletonRows rows={4} label="Loading recommendations" />
        </Card>
      ) : query.isError ? (
        <Alert variant="error" title="Recommendations unavailable">
          We could not load your scans. Please try again shortly.
        </Alert>
      ) : rows.length === 0 ? (
        <Card>
          <EmptyState
            icon={Radar}
            title="Nothing to fix yet"
            description="Run your first scan and your recommendations will appear here."
            action={
              <Link href="/dashboard/domains" className={getButtonClassName('primary', 'md')}>
                Go to domains
              </Link>
            }
          />
        </Card>
      ) : needFix.length > 1 ? (
        <>
          <Card>
            <h2 className="text-h3 font-semibold text-on-surface">
              {needFix.length} domains need fixing
            </h2>
            <ul className="mt-2 divide-y divide-outline-subtle">
              {needFix.map((s) => (
                <li key={s.scanId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="break-all font-mono font-semibold text-on-surface">{s.domain}</p>
                    <p className="text-body-sm font-semibold text-error">
                      {urgentByDomain.get(s.domainId ?? '')} to fix
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/dashboard/scans/${s.scanId}`} className={getButtonClassName('secondary', 'sm')}>
                      <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>View report</span>
                    </Link>
                    <Link href={`/dashboard/fix-wizard/${s.scanId}`} className={getButtonClassName('primary', 'sm')}>
                      <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Fix this</span>
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
          {rows.length > needFix.length && (
            <p className="text-body-sm text-on-surface-muted">
              {rows.length - needFix.length} other domain{rows.length - needFix.length === 1 ? '' : 's'} have
              nothing urgent to fix.
            </p>
          )}
        </>
      ) : (
        <>
          {urgentKnown && (
            <Card>
              <EmptyState
                icon={CheckCircle2}
                title="Nothing urgent to fix"
                description="Your latest scans found no urgent problems. Scan again after any change to your email or domain settings."
              />
            </Card>
          )}
          <Card>
            <DataTable caption="Latest scan for each domain" columns={columns} rows={rows} getRowKey={(s) => s.scanId} />
          </Card>
        </>
      )}
    </div>
  );
}
