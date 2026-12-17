'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/card';
import { DataTable, type DataTableColumn, type SortState } from '@/components/ui/data-table';
import { ClearFiltersButton } from '@/components/ui/clear-filters-button';
import { Pagination } from '@/components/ui/pagination';
import { RowMenu, ScoreCell } from '@/components/ui/table-cells';
import { StatusBadge } from '@/components/ui/badge';
import { apiRequest } from '@/lib/api/client';
import { useDebouncedValue } from '@/lib/hooks/use-debounced-value';
import { TypedConfirmDialog } from './typed-confirm-dialog';
import { Input, Select } from '@/components/ui/field';

interface AdminDomainRow {
  id: string;
  name: string;
  verified: boolean;
  verificationStatus: string;
  score: number | null;
  grade: string | null;
  owner: { id: string; email: string } | null;
  monitoring: {
    active: boolean;
    status: string;
    consecutiveFailures: number;
    suspendedReason: string | null;
  } | null;
}

interface DomainList {
  items: AdminDomainRow[];
  total: number;
}

type Action = 'remove' | 'suspend' | 'resume' | 'revoke';

const ACTION_COPY: Record<Action, { title: string; description: string; label: string }> = {
  remove: {
    title: 'Remove domain',
    description:
      'Soft-deletes the domain for its owner and stops monitoring. History is kept for audit.',
    label: 'Remove domain',
  },
  suspend: {
    title: 'Suspend monitoring',
    description: 'Stops scheduled scans and alerts for this domain. The domain stays listed.',
    label: 'Suspend monitoring',
  },
  resume: {
    title: 'Resume monitoring',
    description:
      'Re-enables monitors an admin suspended for this domain. Scheduled scans and alerts restart.',
    label: 'Resume monitoring',
  },
  revoke: {
    title: 'Revoke verification',
    description:
      'Removes the verified-ownership claim and pauses monitoring. The owner must re-verify.',
    label: 'Revoke verification',
  },
};

function monitoringLabel(d: AdminDomainRow): string {
  if (!d.monitoring) return 'Off';
  const state = d.monitoring.active ? 'Active' : d.monitoring.status;
  const failures = d.monitoring.consecutiveFailures
    ? ` · ${d.monitoring.consecutiveFailures} failures`
    : '';
  return `${state}${failures}`;
}

/** Table column id -> API sort key (whitelisted server-side). */
const DOMAIN_SORT_KEYS: Record<string, string> = {
  domain: 'name',
  score: 'current_score',
};

export function AdminDomainsManagement() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<SortState | null>(null);
  const [search, setSearch] = useState('');
  const [verified, setVerified] = useState('');
  const [monitoring, setMonitoring] = useState('');
  const [failing, setFailing] = useState(false);
  const [target, setTarget] = useState<{ action: Action; domain: AdminDomainRow } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const debouncedSearch = useDebouncedValue(search, 300);

  const params = new URLSearchParams({ page: String(page), limit: '20' });
  if (debouncedSearch) params.set('search', debouncedSearch);
  if (verified) params.set('verified', verified);
  if (monitoring) params.set('monitoring', monitoring);
  if (failing) params.set('failing', 'true');
  if (sort) {
    params.set('sort', DOMAIN_SORT_KEYS[sort.id]);
    params.set('order', sort.direction);
  }

  const listQuery = useQuery({
    queryKey: ['admin-domains', params.toString()],
    queryFn: () => apiRequest<DomainList>(`/admin/domains?${params.toString()}`),
    refetchInterval: 30_000,
  });

  const mutation = useMutation({
    mutationFn: ({
      action,
      domain,
      reason,
      typed,
    }: {
      action: Action;
      domain: AdminDomainRow;
      reason: string;
      typed: string;
    }) => {
      if (action === 'remove') {
        return apiRequest(`/admin/domains/${domain.id}`, {
          method: 'DELETE',
          body: { reason, confirmDomain: typed },
        });
      }
      const path =
        action === 'suspend'
          ? 'suspend-monitoring'
          : action === 'resume'
            ? 'resume-monitoring'
            : 'revoke-verification';
      return apiRequest(`/admin/domains/${domain.id}/${path}`, {
        method: 'POST',
        body: { reason },
      });
    },
    onSuccess: (_res, vars) => {
      setActionError(null);
      setNotice(`${ACTION_COPY[vars.action].label}: done for ${vars.domain.name}.`);
      setTarget(null);
      void queryClient.invalidateQueries({ queryKey: ['admin-domains'] });
    },
    onError: (err: unknown) =>
      setActionError(err instanceof Error ? err.message : 'Action failed.'),
  });

  const data = listQuery.data;

  const domainColumns: DataTableColumn<AdminDomainRow>[] = [
    {
      id: 'domain',
      header: 'Domain',
      sortable: true,
      primary: true,
      className: 'break-all font-mono text-body-sm font-semibold text-on-surface',
      cell: (d) => d.name,
    },
    {
      id: 'owner',
      header: 'Owner',
      className: 'break-all text-body-sm text-on-surface-subtle',
      cell: (d) => d.owner?.email,
    },
    {
      id: 'verification',
      header: 'Verification',
      cell: (d) => <StatusBadge status={d.verified ? 'PASS' : d.verificationStatus} />,
    },
    {
      id: 'score',
      header: 'Score',
      sortable: true,
      cell: (d) => <ScoreCell score={d.score} grade={d.grade} />,
    },
    {
      id: 'monitoring',
      header: 'Monitoring',
      className: 'text-body-sm text-on-surface-subtle',
      cell: (d) => monitoringLabel(d),
    },
    {
      id: 'actions',
      header: 'Actions',
      align: 'right',
      emptyText: null,
      cell: (d) => (
        <div className="flex items-center justify-end gap-2">
          <RowMenu
            label={`Actions for ${d.name}`}
            items={[
              { label: 'View scans', href: `/admin/scans?search=${encodeURIComponent(d.name)}` },
              ...(d.monitoring?.active
                ? [{ label: 'Suspend monitoring', onSelect: () => setTarget({ action: 'suspend', domain: d }) }]
                : []),
              // The list payload exposes suspendedReason; a 409 from the API (no admin-suspended monitor) is surfaced in the dialog.
              ...(d.monitoring && !d.monitoring.active
                ? [{ label: 'Resume monitoring', onSelect: () => setTarget({ action: 'resume', domain: d }) }]
                : []),
              ...(d.verified
                ? [{ label: 'Revoke verification', onSelect: () => setTarget({ action: 'revoke', domain: d }) }]
                : []),
              { label: 'Remove domain', danger: true, onSelect: () => setTarget({ action: 'remove', domain: d }) },
            ]}
          />
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      {/* The page title lives in the admin shell header. */}
      <p className="text-body-sm text-on-surface-muted">
        Every domain on the platform. Removal and abuse actions are audited.
      </p>

      <Card className="flex flex-wrap items-end gap-3 p-4">
        <label className="relative min-w-[200px] flex-1 basis-full text-caption sm:basis-auto font-semibold text-on-surface-muted">
          Search domain or owner email
          <Search className="absolute bottom-2.5 left-3 h-4 w-4" aria-hidden="true" />
          <Input
            value={search}
            placeholder="e.g. example.com or owner@example.com"
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className="mt-1 block w-full rounded-lg border border-outline bg-surface py-2 pl-9 pr-3 text-body-sm font-normal text-on-surface"
          />
        </label>
        <label className="text-caption font-semibold text-on-surface-muted">
          Verified
          <Select
            value={verified}
            onChange={(e) => {
              setVerified(e.target.value);
              setPage(1);
            }}
            className="mt-1 block w-auto rounded-lg border border-outline bg-surface px-3 py-2 text-body-sm font-normal"
          >
            <option value="">All</option>
            <option value="true">Verified</option>
            <option value="false">Unverified</option>
          </Select>
        </label>
        <label className="text-caption font-semibold text-on-surface-muted">
          Monitoring
          <Select
            value={monitoring}
            onChange={(e) => {
              setMonitoring(e.target.value);
              setPage(1);
            }}
            className="mt-1 block w-auto rounded-lg border border-outline bg-surface px-3 py-2 text-body-sm font-normal"
          >
            <option value="">All</option>
            <option value="true">Active</option>
            <option value="false">Not active</option>
          </Select>
        </label>
        <label className="flex items-center gap-2 pb-2 text-caption font-semibold text-on-surface-muted">
          <input
            type="checkbox"
            checked={failing}
            onChange={(e) => {
              setFailing(e.target.checked);
              setPage(1);
            }}
          />
          Failing monitors only
        </label>
        {(search || verified || monitoring || failing) && (
          <ClearFiltersButton
            onClick={() => {
              setSearch('');
              setVerified('');
              setMonitoring('');
              setFailing(false);
              setPage(1);
            }}
          />
        )}
      </Card>

      {notice && (
        <p
          role="status"
          className="rounded-lg border border-pass/30 bg-pass-container p-3 text-body-sm text-on-pass-container"
        >
          {notice}
        </p>
      )}

      <Card className="overflow-hidden" padding="none">
        <DataTable
          caption="Platform domains"
          columns={domainColumns}
          rows={data?.items ?? []}
          getRowKey={(d) => d.id}
          sort={sort}
          onSortChange={(next) => {
            setSort(next);
            setPage(1);
          }}
          isLoading={listQuery.isLoading}
          loadingLabel="Loading domains"
          error={
            listQuery.isError
              ? listQuery.error instanceof Error
                ? listQuery.error.message
                : 'Unable to load domains.'
              : null
          }
          onRetry={() => void listQuery.refetch()}
          emptyTitle="No domains match these filters"
          emptyDescription="Try widening the verification, monitoring or search filters."
        />
        <Pagination
          page={page}
          limit={20}
          total={data?.total ?? 0}
          onPageChange={setPage}
          isLoading={listQuery.isFetching}
        />
      </Card>

      <TypedConfirmDialog
        open={target !== null}
        title={target ? `${ACTION_COPY[target.action].title}: ${target.domain.name}` : ''}
        description={target ? ACTION_COPY[target.action].description : ''}
        confirmLabel={target ? ACTION_COPY[target.action].label : ''}
        expectedText={target?.action === 'remove' ? target.domain.name : undefined}
        expectedLabel="Type the domain name to confirm"
        pending={mutation.isPending}
        error={actionError}
        onCancel={() => {
          setTarget(null);
          setActionError(null);
        }}
        onConfirm={({ reason, typed }) =>
          target &&
          mutation.mutate({ action: target.action, domain: target.domain, reason, typed })
        }
      />
    </div>
  );
}
