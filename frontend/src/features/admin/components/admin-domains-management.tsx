'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ClearFiltersButton } from '@/components/ui/clear-filters-button';
import { Pagination } from '@/components/ui/pagination';
import { apiRequest } from '@/lib/api/client';
import { useDebouncedValue } from '@/lib/hooks/use-debounced-value';
import { TypedConfirmDialog } from './typed-confirm-dialog';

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

type Action = 'remove' | 'suspend' | 'revoke';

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

export function AdminDomainsManagement() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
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
      const path = action === 'suspend' ? 'suspend-monitoring' : 'revoke-verification';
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

  const renderActions = (d: AdminDomainRow, className: string) => (
    <div className={className}>
      {d.monitoring?.active && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setTarget({ action: 'suspend', domain: d })}
        >
          Suspend monitoring
        </Button>
      )}
      {d.verified && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setTarget({ action: 'revoke', domain: d })}
        >
          Revoke verification
        </Button>
      )}
      <Button
        size="sm"
        variant="danger"
        onClick={() => setTarget({ action: 'remove', domain: d })}
      >
        Remove
      </Button>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* The page title lives in the admin shell header. */}
      <p className="text-[13px] text-on-surface-muted">
        Every domain on the platform. Removal and abuse actions are audited.
      </p>

      <Card className="flex flex-wrap items-end gap-3 p-4">
        <label className="relative min-w-[200px] flex-1 basis-full text-[12px] sm:basis-auto font-semibold text-on-surface-muted">
          Search domain or owner email
          <Search className="absolute bottom-2.5 left-3 h-4 w-4" aria-hidden="true" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className="mt-1 block w-full rounded-lg border border-outline bg-surface py-2 pl-9 pr-3 text-[13px] font-normal text-on-surface"
          />
        </label>
        <label className="text-[12px] font-semibold text-on-surface-muted">
          Verified
          <select
            value={verified}
            onChange={(e) => {
              setVerified(e.target.value);
              setPage(1);
            }}
            className="mt-1 block rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] font-normal"
          >
            <option value="">All</option>
            <option value="true">Verified</option>
            <option value="false">Unverified</option>
          </select>
        </label>
        <label className="text-[12px] font-semibold text-on-surface-muted">
          Monitoring
          <select
            value={monitoring}
            onChange={(e) => {
              setMonitoring(e.target.value);
              setPage(1);
            }}
            className="mt-1 block rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] font-normal"
          >
            <option value="">All</option>
            <option value="true">Active</option>
            <option value="false">Not active</option>
          </select>
        </label>
        <label className="flex items-center gap-2 pb-2 text-[12px] font-semibold text-on-surface-muted">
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
          className="rounded-lg border border-pass/30 bg-pass-container p-3 text-[13px] text-on-pass-container"
        >
          {notice}
        </p>
      )}
      {listQuery.isError && (
        <p role="alert" className="text-[13px] text-error">
          {listQuery.error instanceof Error ? listQuery.error.message : 'Unable to load domains.'}
        </p>
      )}

      <Card className="p-0">
        <div className="min-[1100px]:hidden">
          <ul className="divide-y divide-outline-subtle">
            {data?.items.map((d) => (
              <li key={d.id} className="space-y-3 p-4 text-[12px]">
                <div className="flex items-start justify-between gap-3">
                  <span className="min-w-0 break-all font-mono text-[13px] font-semibold text-on-surface">
                    {d.name}
                  </span>
                  <span className="shrink-0 tabular-nums text-on-surface">
                    {d.score ?? '—'} {d.grade ? `(${d.grade})` : ''}
                  </span>
                </div>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
                  <div className="col-span-2">
                    <dt className="text-on-surface-muted">Owner</dt>
                    <dd className="break-all text-on-surface-subtle">{d.owner?.email ?? '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-on-surface-muted">Verification</dt>
                    <dd className="text-on-surface">{d.verified ? 'Verified' : d.verificationStatus}</dd>
                  </div>
                  <div>
                    <dt className="text-on-surface-muted">Monitoring</dt>
                    <dd className="text-on-surface">{monitoringLabel(d)}</dd>
                  </div>
                </dl>
                {renderActions(d, 'flex flex-wrap gap-1.5')}
              </li>
            ))}
            {data && data.items.length === 0 && (
              <li className="px-4 py-6 text-center text-on-surface-muted">
                No domains match these filters.
              </li>
            )}
          </ul>
        </div>
        <div className="hidden overflow-x-auto min-[1100px]:block">
          <table className="fit-table w-full border-collapse text-left text-[12px]">
            <thead>
              <tr className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
                <th scope="col" className="px-4 py-2.5">Domain</th>
                <th scope="col" className="px-4 py-2.5">Owner</th>
                <th scope="col" className="px-4 py-2.5">Verification</th>
                <th scope="col" className="px-4 py-2.5">Score</th>
                <th scope="col" className="px-4 py-2.5">Monitoring</th>
                <th scope="col" className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-subtle">
              {data?.items.map((d) => (
                <tr key={d.id}>
                  <td className="px-4 py-2.5 font-mono text-on-surface">{d.name}</td>
                  <td className="px-4 py-2.5 text-on-surface-subtle">{d.owner?.email ?? '—'}</td>
                  <td className="px-4 py-2.5">{d.verified ? 'Verified' : d.verificationStatus}</td>
                  <td className="px-4 py-2.5 tabular-nums">
                    {d.score ?? '—'} {d.grade ? `(${d.grade})` : ''}
                  </td>
                  <td className="px-4 py-2.5">
                    {monitoringLabel(d)}
                  </td>
                  <td className="px-4 py-2.5">
                    {renderActions(d, 'flex flex-wrap justify-end gap-1.5')}
                  </td>
                </tr>
              ))}
              {data && data.items.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-on-surface-muted">
                    No domains match these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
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
