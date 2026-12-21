'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ClearFiltersButton } from '@/components/ui/clear-filters-button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/field';
import { Pagination } from '@/components/ui/pagination';
import { SkeletonRows } from '@/components/ui/skeleton';
import { Tabs } from '@/components/ui/tabs';
import { DnsFixProposalCard } from '@/features/admin/components/dns-fix-proposal-card';
import {
  adminFetchDnsFixes,
  type FixProposalStatus,
} from '@/features/pro/api/pro.api';

const PAGE_SIZE = 20;

type Tab = 'ALL' | 'REQUESTED' | 'PROPOSED' | 'APPLIED' | 'FAILED' | 'CLOSED';
const TABS: ReadonlyArray<{ key: Tab; label: string }> = [
  { key: 'ALL', label: 'All' },
  { key: 'REQUESTED', label: 'Requested' },
  { key: 'PROPOSED', label: 'Proposed' },
  { key: 'APPLIED', label: 'Applied' },
  { key: 'FAILED', label: 'Failed' },
  { key: 'CLOSED', label: 'Closed' },
];

export default function AdminDnsFixesPage() {
  const [tab, setTab] = useState<Tab>('ALL');
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(1);
  const [unpaidOnly, setUnpaidOnly] = useState(false);

  useEffect(() => {
    const q = (new URLSearchParams(window.location.search).get('q') ?? '').trim();
    if (q) {
      setSearch(q);
      setTerm(q);
    }
  }, []);

  const status: FixProposalStatus | undefined =
    tab === 'ALL' ? undefined : tab;
  const q = useQuery({
    queryKey: ['admin-dns-fixes', status ?? 'ALL', term, page, unpaidOnly],
    queryFn: () =>
      adminFetchDnsFixes({
        status,
        q: term || undefined,
        billing: unpaidOnly ? 'UNLINKED' : undefined,
        page,
        pageSize: PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
  });
  const counts = q.data?.counts ?? {};
  const total = Object.values(counts).reduce((a, b) => a + (b ?? 0), 0);
  const hasFilters = Boolean(term || search || unpaidOnly || tab !== 'ALL');

  return (
    <div className="space-y-3">
      <p className="text-body-sm text-on-surface-muted">
        Customer help requests. A proposal never changes DNS: the customer’s
        owner or admin must approve it. Only when the customer explicitly
        authorised direct apply can staff apply a previewed fix. Staff cannot
        see Cloudflare tokens.
      </p>
      <Tabs
        label="Filter by status"
        idPrefix="dns-fixes"
        value={tab}
        onChange={(k) => {
          setTab(k as Tab);
          setPage(1);
        }}
        items={TABS.map((t) => ({
          key: t.key,
          label: t.label,
          badge: t.key === 'ALL' ? total : (counts[t.key] ?? 0),
        }))}
      />
      <form
        className="flex gap-2"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setTerm(search.trim());
          setPage(1);
        }}
      >
        <Input
          aria-label="Search by domain or workspace"
          placeholder="Search domain or workspace"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Button size="sm" type="submit">
          Search
        </Button>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-body-sm">
          <input
            type="checkbox"
            checked={unpaidOnly}
            onChange={(e) => {
              setUnpaidOnly(e.target.checked);
              setPage(1);
            }}
            data-testid="dns-fixes-unpaid-filter"
          />
          Only requests with no Done for You order
        </label>
        {hasFilters && (
          <ClearFiltersButton
            onClick={() => {
              setSearch('');
              setTerm('');
              setUnpaidOnly(false);
              setTab('ALL');
              setPage(1);
            }}
          />
        )}
      </div>
      <div
        role="tabpanel"
        id={`dns-fixes-panel-${tab}`}
        aria-labelledby={`dns-fixes-tab-${tab}`}
        className="space-y-3"
      >
        {q.isLoading && (
          <SkeletonRows rows={3} label="Loading DNS fix requests" />
        )}
        {q.error && (
          <Alert
            variant="error"
            action={
              <Button size="sm" variant="secondary" onClick={() => void q.refetch()}>
                Retry
              </Button>
            }
          >
            Unable to load requests.
          </Alert>
        )}
        {q.data?.items.length === 0 && (
          <EmptyState
            title="No DNS fix requests match"
            description={
              hasFilters
                ? 'Try clearing or changing your filters to see other requests.'
                : 'Customer DNS help requests will appear here when submitted.'
            }
          />
        )}
        {q.data?.items.map((p) => <DnsFixProposalCard key={p.id} p={p} />)}
        {q.data && (
          <Pagination
            page={q.data.page}
            limit={q.data.pageSize}
            total={q.data.total}
            onPageChange={setPage}
          />
        )}
      </div>
    </div>
  );
}
