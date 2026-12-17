'use client';

import { useQuery } from '@tanstack/react-query';
import { FileText, Radar, Wrench } from 'lucide-react';
import Link from 'next/link';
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
 * Fix recommendations are produced per scan, so this page only lists each domain's latest
 * finished scan with links into the existing report and Fix Wizard. It adds no new API.
 */
export function FixRecommendationsPage() {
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
        title="Fix recommendations"
        description="Step-by-step fixes for the problems found in each domain's latest scan. Scan a domain again after you make changes to see the result."
      />
      {query.isLoading ? (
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
      ) : (
        <Card>
          <DataTable caption="Latest scan for each domain" columns={columns} rows={rows} getRowKey={(s) => s.scanId} />
        </Card>
      )}
    </div>
  );
}
