'use client';

import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Search } from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';
import { AdminShell } from '@/components/layout/admin-shell';
import { Card } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import { apiRequest } from '@/lib/api/client';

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
  const [actionFilter, setActionFilter] = useState('ALL');
  const [entityFilter, setEntityFilter] = useState('ALL');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const queryParams = new URLSearchParams({
    limit: '25',
    page: String(page),
  });
  if (actorSearch.trim()) queryParams.set('search', actorSearch.trim());
  if (actionFilter !== 'ALL') queryParams.set('action', actionFilter);
  if (entityFilter !== 'ALL') queryParams.set('entityType', entityFilter);

  const auditQuery = useQuery({
    queryKey: ['admin-audit', page, actorSearch, actionFilter, entityFilter],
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

  return (
    <>
      {auditQuery.error && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] font-medium text-on-error-container"
        >
          {auditQuery.error instanceof Error
            ? auditQuery.error.message
            : 'Unable to load audit logs.'}
        </div>
      )}

      {/* Filter Controls */}
      <Card className="grid grid-cols-1 items-center gap-3 p-4 sm:grid-cols-3">
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-3 h-4 w-4 text-on-surface-muted"
            aria-hidden="true"
          />
          <input
            type="text"
            aria-label="Search actor email"
            value={actorSearch}
            onChange={(e) => {
              setActorSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search actor email..."
            className="w-full rounded-lg border border-outline bg-surface py-2 pl-9 pr-3 font-mono text-[12px] text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:outline-none"
          />
        </div>

        <select
          aria-label="Filter by action"
          value={actionFilter}
          onChange={(e) => {
            setActionFilter(e.target.value);
            setPage(1);
          }}
          className="w-full rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] text-on-surface"
        >
          <option value="ALL">All Actions</option>
          {uniqueActions.map((act) => (
            <option key={act} value={act}>
              {act}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by entity type"
          value={entityFilter}
          onChange={(e) => {
            setEntityFilter(e.target.value);
            setPage(1);
          }}
          className="w-full rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] text-on-surface"
        >
          <option value="ALL">All Entity Types</option>
          {uniqueEntities.map((ent) => (
            <option key={ent} value={ent}>
              {ent}
            </option>
          ))}
        </select>

        {(actorSearch || actionFilter !== 'ALL' || entityFilter !== 'ALL') && (
          <div className="sm:col-span-3 flex justify-end">
            <button
              type="button"
              onClick={() => {
                setActorSearch('');
                setActionFilter('ALL');
                setEntityFilter('ALL');
                setPage(1);
              }}
              className="rounded-lg px-3 py-1.5 text-[12px] font-semibold text-on-surface-subtle hover:bg-surface-subtle hover:text-on-surface cursor-pointer"
            >
              Clear filters
            </button>
          </div>
        )}
      </Card>

      {/* Security Audit Table */}
      <Card className="overflow-hidden p-0">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
                <th scope="col" className="px-6 py-3">
                  Action
                </th>
                <th scope="col" className="px-4 py-3">
                  Entity
                </th>
                <th scope="col" className="px-4 py-3">
                  Actor Email
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Timestamp
                </th>
                <th scope="col" className="px-6 py-3 text-right">
                  Diff
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-subtle text-[13px]">
              {auditQuery.isLoading && (
                <tr>
                  <td
                    colSpan={5}
                    className="px-6 py-10 text-center text-on-surface-muted"
                  >
                    Loading audit logs...
                  </td>
                </tr>
              )}
              {!auditQuery.isLoading && items.length === 0 && (
                <tr>
                  <td
                    colSpan={5}
                    className="px-6 py-10 text-center text-on-surface-muted"
                  >
                    No audit events match your filters.
                  </td>
                </tr>
              )}
              {!auditQuery.isLoading &&
                items.map((a) => {
                  const hasDiff = a.before !== null || a.after !== null;
                  const isExpanded = expandedId === a.id;
                  return (
                    <Fragment key={a.id}>
                      <tr className="hover:bg-surface-subtle">
                        <td className="whitespace-nowrap px-6 py-4">
                          <span
                            title={a.action}
                            className="inline-flex rounded bg-surface-muted px-2.5 py-1 text-[12px] font-semibold text-on-surface"
                          >
                            {formatAuditAction(a.action)}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-4 py-4 font-mono text-[12px] text-on-surface-subtle">
                          <span>{a.entityType}</span>
                          {a.entityId && (
                            <span className="ml-1.5 text-on-surface-muted">
                              ({a.entityId.slice(0, 8)})
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-4 font-mono text-[12px] text-on-surface">
                          {a.actorEmail ?? 'System'}
                        </td>
                        <td className="whitespace-nowrap px-4 py-4 text-right tabular-nums text-on-surface-muted">
                          {new Date(a.createdAt).toLocaleString()}
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-right">
                          {hasDiff ? (
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              aria-controls={`audit-diff-${a.id}`}
                              onClick={() =>
                                setExpandedId(isExpanded ? null : a.id)
                              }
                              className="inline-flex items-center gap-1 text-[12px] font-medium text-primary hover:underline"
                            >
                              <span>{isExpanded ? 'Hide' : 'Details'}</span>
                              {isExpanded ? (
                                <ChevronUp
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                              ) : (
                                <ChevronDown
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                              )}
                            </button>
                          ) : (
                            <span className="text-[12px] text-on-surface-muted">
                              —
                            </span>
                          )}
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr
                          id={`audit-diff-${a.id}`}
                          className="bg-surface-subtle"
                        >
                          <td colSpan={5} className="px-6 py-3">
                            <pre className="max-h-56 overflow-auto rounded-lg border border-outline bg-surface p-3 font-mono text-[12px] text-on-surface-subtle">
                              {JSON.stringify(
                                {
                                  entityId: a.entityId,
                                  before: a.before,
                                  after: a.after,
                                },
                                null,
                                2,
                              )}
                            </pre>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
            </tbody>
          </table>
        </div>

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
    <AdminShell title="Platform Audit Logs">
      {() => <AuditLogsContent />}
    </AdminShell>
  );
}
