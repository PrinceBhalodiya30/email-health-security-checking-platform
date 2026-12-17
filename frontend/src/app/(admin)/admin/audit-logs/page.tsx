'use client';

import { useDebouncedValue } from '@/lib/hooks/use-debounced-value';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, RefreshCw, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { Card } from '@/components/ui/card';
import { ClearFiltersButton } from '@/components/ui/clear-filters-button';
import { Pagination } from '@/components/ui/pagination';
import { DateCell } from '@/components/ui/table-cells';
import { apiRequest } from '@/lib/api/client';
import { Input, Select } from '@/components/ui/field';

interface AdminAuditItem {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  actorEmail: string | null;
  createdAt: string;
}

interface AdminAuditResponse {
  items: AdminAuditItem[];
  availableActions?: string[];
  availableEntityTypes?: string[];
  total: number;
}

function AuditLogsContent() {
  const [page, setPage] = useState(1);
  const [actorSearch, setActorSearch] = useState('');
  const debouncedActorSearch = useDebouncedValue(actorSearch);
  const [actionFilter, setActionFilter] = useState('ALL');
  const [entityFilter, setEntityFilter] = useState('ALL');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const queryParams = new URLSearchParams({
    limit: '25',
    page: String(page),
  });
  if (debouncedActorSearch.trim())
    queryParams.set('search', debouncedActorSearch.trim());
  if (actionFilter !== 'ALL') queryParams.set('action', actionFilter);
  if (entityFilter !== 'ALL') queryParams.set('entityType', entityFilter);

  const auditQuery = useQuery({
    queryKey: ['admin-audit', page, debouncedActorSearch, actionFilter, entityFilter],
    queryFn: () =>
      apiRequest<AdminAuditResponse>(
        `/admin/audit-logs?${queryParams.toString()}`,
      ),
  });

  const items = useMemo(() => auditQuery.data?.items ?? [], [auditQuery.data]);
  const total = auditQuery.data?.total ?? 0;

  const uniqueActions = useMemo(
    () =>
      auditQuery.data?.availableActions ??
      Array.from(new Set(items.map((i) => i.action))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [auditQuery.data?.availableActions, items],
  );
  const uniqueEntities = useMemo(
    () =>
      auditQuery.data?.availableEntityTypes ??
      Array.from(new Set(items.map((i) => i.entityType))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [auditQuery.data?.availableEntityTypes, items],
  );

  const auditColumns: DataTableColumn<AdminAuditItem>[] = [
    {
      id: 'action',
      header: 'Action',
      primary: true,
      cell: (a) => (
        <span
          title={a.action}
          className="inline-flex rounded bg-surface-muted px-2.5 py-1 text-caption font-semibold text-on-surface"
        >
          {formatAuditAction(a.action)}
        </span>
      ),
    },
    {
      id: 'entity',
      header: 'Entity',
      className: 'font-mono text-caption text-on-surface-subtle',
      cell: (a) => (
        <span title={a.entityId ? `${a.entityType} ${a.entityId}` : a.entityType}>
          {a.entityType}
          {a.entityId && <span className="ml-1.5 text-on-surface-muted">({a.entityId.slice(0, 8)})</span>}
        </span>
      ),
    },
    {
      id: 'actor',
      header: 'Actor Email',
      className: 'break-all text-caption text-on-surface',
      cell: (a) => a.actorEmail ?? 'System',
    },
    {
      id: 'time',
      header: 'Timestamp',
      align: 'right',
      cell: (a) => <DateCell value={a.createdAt} />,
    },
    {
      id: 'diff',
      header: 'Diff',
      align: 'right',
      emptyText: null,
      cell: (a) => {
        const hasDiff = a.before !== null || a.after !== null;
        if (!hasDiff) return <span className="text-caption text-on-surface-muted">—</span>;
        const isExpanded = expandedId === a.id;
        return (
          <button
            type="button"
            aria-expanded={isExpanded}
            aria-controls={`${a.id}-detail`}
            onClick={() => setExpandedId(isExpanded ? null : a.id)}
            className="inline-flex items-center gap-1 text-caption font-medium text-primary hover:underline"
          >
            <span>{isExpanded ? 'Hide' : 'Details'}</span>
            {isExpanded ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
        );
      },
    },
  ];

  return (
    <>
      <div className="flex justify-end">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void auditQuery.refetch()}
          disabled={auditQuery.isFetching}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Refresh</span>
        </Button>
      </div>

      {/* Filter Controls */}
      <Card className="grid grid-cols-1 items-center gap-3 p-4 sm:grid-cols-3">
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-3 h-4 w-4 text-on-surface-muted"
            aria-hidden="true"
          />
          <Input
            type="text"
            aria-label="Search actor email"
            value={actorSearch}
            onChange={(e) => {
              setActorSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search actor email..."
            className="w-full rounded-lg border border-outline bg-surface py-2 pl-9 pr-3 font-mono text-caption text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:outline-none"
          />
        </div>

        <Select
          aria-label="Filter by action"
          value={actionFilter}
          onChange={(e) => {
            setActionFilter(e.target.value);
            setPage(1);
          }}
          className="w-full rounded-lg border border-outline bg-surface px-3 py-2 text-body-sm text-on-surface"
        >
          <option value="ALL">All Actions</option>
          {uniqueActions.map((act) => (
            <option key={act} value={act}>
              {formatAuditAction(act)}
            </option>
          ))}
        </Select>

        <Select
          aria-label="Filter by entity type"
          value={entityFilter}
          onChange={(e) => {
            setEntityFilter(e.target.value);
            setPage(1);
          }}
          className="w-full rounded-lg border border-outline bg-surface px-3 py-2 text-body-sm text-on-surface"
        >
          <option value="ALL">All Entity Types</option>
          {uniqueEntities.map((ent) => (
            <option key={ent} value={ent}>
              {ent}
            </option>
          ))}
        </Select>

        {(actorSearch || actionFilter !== 'ALL' || entityFilter !== 'ALL') && (
          <div className="sm:col-span-3 flex justify-end">
            <ClearFiltersButton
              onClick={() => {
                setActorSearch('');
                setActionFilter('ALL');
                setEntityFilter('ALL');
                setPage(1);
              }}
            />
          </div>
        )}
      </Card>

      {/* Security Audit Table */}
      <Card className="overflow-hidden" padding="none">
        <DataTable
          caption="Platform audit events"
          columns={auditColumns}
          rows={items}
          getRowKey={(a) => a.id}
          isLoading={auditQuery.isLoading}
          loadingLabel="Loading audit logs"
          error={
            auditQuery.error
              ? auditQuery.error instanceof Error
                ? auditQuery.error.message
                : 'Unable to load audit logs.'
              : null
          }
          onRetry={() => void auditQuery.refetch()}
          emptyTitle="No audit events match your filters"
          emptyDescription="Try widening the action, entity or actor filters."
          expandedRowId={expandedId}
          renderExpanded={(a) => (
            <pre className="max-h-56 overflow-auto rounded-lg border border-outline bg-surface p-3 font-mono text-caption text-on-surface-subtle">
              {JSON.stringify({ entityId: a.entityId, before: a.before, after: a.after }, null, 2)}
            </pre>
          )}
        />

        <Pagination
          page={page}
          limit={25}
          total={total}
          onPageChange={setPage}
          isLoading={auditQuery.isFetching}
        />
      </Card>
    </>
  );
}

const ACTION_LABELS: Record<string, string> = {
  'admin.user_role_updated': 'Changed platform role',
  'admin.user_viewed': 'Viewed user detail',
  'admin.user_sessions_revoked': 'Revoked user sessions',
  'admin.scan_viewed': 'Viewed scan detail',
  'auth.magic_link_verified': 'Signed in (magic link)',
  'auth.google_oauth_verified': 'Signed in (Google)',
  'auth.logout': 'Signed out',
  'auth.account_deleted': 'Deleted account',
  'auth.refresh_token_reuse_detected': 'Refresh token reuse detected',
  'auth.magic_link_blocked_policy': 'Blocked disposable sign-in',
  'auth.magic_link_delivery_failed': 'Magic-link delivery failed',
};

function formatAuditAction(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

export default function AdminAuditLogsPage() {
  return (
    <AuditLogsContent />
  );
}
