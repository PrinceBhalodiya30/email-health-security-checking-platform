'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import { AuthUser } from '@/features/auth/use-auth';
import { apiRequest } from '@/lib/api/client';

export interface AdminUserItem {
  id: string;
  email: string;
  name: string | null;
  companyName: string | null;
  role: 'USER' | 'ADMIN';
  emailVerifiedAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  domainCount: number;
}

interface AdminUserDetail {
  id: string;
  email: string;
  name: string | null;
  companyName: string | null;
  role: 'USER' | 'ADMIN';
  emailVerifiedAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  domains: Array<{
    id: string;
    name: string;
    verifiedAt: string | null;
    currentScore: number | null;
    currentGrade: string | null;
  }>;
  activeSessions: Array<{
    id: string;
    userAgent: string | null;
    createdAt: string;
    lastSeenAt: string | null;
    expiresAt: string;
  }>;
}

export function AdminUsersManagement({
  currentUser,
}: Readonly<{ currentUser: AuthUser }>) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'ALL' | 'ADMIN' | 'USER'>('ALL');
  const [page, setPage] = useState(1);
  const [pendingRoleChange, setPendingRoleChange] = useState<{
    userId: string;
    email: string;
    role: 'USER' | 'ADMIN';
    reason: string;
  } | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!statusMsg) return;
    const timer = setTimeout(() => setStatusMsg(null), 4000);
    return () => clearTimeout(timer);
  }, [statusMsg]);

  const usersQuery = useQuery({
    queryKey: ['admin-users', search, roleFilter, page],
    queryFn: () => {
      const params = new URLSearchParams({
        limit: '20',
        page: String(page),
      });
      if (search.trim()) params.set('search', search.trim());
      if (roleFilter !== 'ALL') params.set('role', roleFilter);
      return apiRequest<{ items: AdminUserItem[]; total: number }>(
        `/admin/users?${params.toString()}`,
      );
    },
  });

  const roleMutation = useMutation({
    mutationFn: ({
      userId,
      role,
      reason,
    }: {
      userId: string;
      role: 'USER' | 'ADMIN';
      reason?: string;
    }) =>
      apiRequest(`/admin/users/${userId}/role`, {
        method: 'PATCH',
        body: { role, ...(reason?.trim() ? { reason: reason.trim() } : {}) },
      }),
    onMutate: () => {
      setErrMsg(null);
      setStatusMsg(null);
    },
    onSuccess: () => {
      setErrMsg(null);
      setStatusMsg('User platform role updated.');
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-user-detail'] });
    },
    onError: (err: unknown) => {
      setStatusMsg(null);
      setErrMsg(
        err instanceof Error ? err.message : 'Unable to update user role.',
      );
    },
  });

  const userDetailQuery = useQuery({
    queryKey: ['admin-user-detail', selectedUserId],
    enabled: Boolean(selectedUserId),
    queryFn: () =>
      apiRequest<AdminUserDetail>(`/admin/users/${selectedUserId}`),
  });

  const revokeSessionsMutation = useMutation({
    mutationFn: (userId: string) =>
      apiRequest<{ userId: string; revokedCount: number }>(
        `/admin/users/${userId}/revoke-sessions`,
        { method: 'POST', body: { reason: 'Admin force sign-out' } },
      ),
    onSuccess: (res) => {
      setStatusMsg(`Revoked ${res.revokedCount} active session(s).`);
      void queryClient.invalidateQueries({ queryKey: ['admin-user-detail'] });
    },
    onError: (err: unknown) => {
      setErrMsg(
        err instanceof Error ? err.message : 'Unable to revoke sessions.',
      );
    },
  });

  const users = usersQuery.data?.items ?? [];
  const totalUsers = usersQuery.data?.total ?? 0;

  let usersTableBody: React.ReactNode;
  if (usersQuery.isLoading) {
    usersTableBody = (
      <tr>
        <td
          colSpan={6}
          className="px-6 py-10 text-center text-on-surface-muted"
        >
          Loading users...
        </td>
      </tr>
    );
  } else if (users.length === 0) {
    usersTableBody = (
      <tr>
        <td
          colSpan={6}
          className="px-6 py-10 text-center text-on-surface-muted"
        >
          No users matched your search.
        </td>
      </tr>
    );
  } else {
    usersTableBody = users.map((u) => (
      <tr key={u.id} className="hover:bg-surface-subtle">
        <td className="whitespace-nowrap px-6 py-4 font-mono text-[12px] text-on-surface">
          <div>{u.email}</div>
          <span
            className={`mt-1 inline-flex rounded-full px-2 py-0.5 font-sans text-[10px] font-semibold uppercase ${
              u.emailVerifiedAt
                ? 'bg-pass-container text-on-pass-container'
                : 'bg-warn-container text-on-warn-container'
            }`}
          >
            {u.emailVerifiedAt ? 'Verified' : 'Unverified'}
          </span>
        </td>
        <td className="whitespace-nowrap px-4 py-4 text-on-surface">
          {u.name || '—'}
        </td>
        <td className="whitespace-nowrap px-4 py-4">
          <select
            aria-label={`Platform role for ${u.email}`}
            value={u.role}
            disabled={u.id === currentUser.id || roleMutation.isPending}
            onChange={(e) =>
              setPendingRoleChange({
                userId: u.id,
                email: u.email,
                role: e.target.value as 'USER' | 'ADMIN',
                reason: '',
              })
            }
            className="rounded border border-outline bg-surface px-3 py-1.5 font-mono text-[12px] font-semibold text-on-surface disabled:opacity-60"
          >
            <option value="ADMIN">ADMIN</option>
            <option value="USER">USER</option>
          </select>
        </td>
        <td className="whitespace-nowrap px-4 py-4 text-right font-mono text-[12px] tabular-nums text-on-surface">
          {u.domainCount}
        </td>
        <td className="whitespace-nowrap px-4 py-4 text-right tabular-nums text-on-surface-muted">
          {u.lastLoginAt
            ? new Date(u.lastLoginAt).toLocaleString()
            : 'Never'}
        </td>
        <td className="whitespace-nowrap px-6 py-4 text-right">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setSelectedUserId(u.id)}
          >
            Inspect
          </Button>
        </td>
      </tr>
    ));
  }

  let userDetailTitle = userDetailQuery.data?.email ?? 'User details';
  if (userDetailQuery.isLoading) {
    userDetailTitle = 'Loading user...';
  } else if (userDetailQuery.isError) {
    userDetailTitle = 'Unable to load user details';
  }

  return (
    <>
      {errMsg && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] font-medium text-on-error-container"
        >
          {errMsg}
        </div>
      )}
      {usersQuery.error && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] font-medium text-on-error-container"
        >
          {usersQuery.error instanceof Error
            ? usersQuery.error.message
            : 'Unable to load users.'}
        </div>
      )}
      {statusMsg && (
        <div className="rounded-lg border border-pass/30 bg-pass-container p-3 text-[13px] font-medium text-on-pass-container">
          {statusMsg}
        </div>
      )}

      {pendingRoleChange && (
        <Card className="flex flex-col gap-3 border-warn/40 bg-warn-container/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[13px] font-medium text-on-surface">
              Change platform role for{' '}
              <span className="font-mono font-semibold">
                {pendingRoleChange.email}
              </span>{' '}
              to <span className="font-mono font-semibold">{pendingRoleChange.role}</span>?
            </p>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setPendingRoleChange(null)}
                disabled={roleMutation.isPending}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={roleMutation.isPending}
                onClick={() => {
                  const target = pendingRoleChange;
                  setPendingRoleChange(null);
                  roleMutation.mutate({
                    userId: target.userId,
                    role: target.role,
                    reason: target.reason,
                  });
                }}
              >
                Confirm
              </Button>
            </div>
          </div>
          <input
            type="text"
            aria-label="Reason for role change"
            value={pendingRoleChange.reason}
            onChange={(e) =>
              setPendingRoleChange((prev) =>
                prev ? { ...prev, reason: e.target.value } : null,
              )
            }
            placeholder="Optional reason for audit log (e.g. Support onboarding)"
            className="w-full rounded-lg border border-outline bg-surface px-3 py-1.5 text-[12px] text-on-surface"
          />
        </Card>
      )}

      {selectedUserId && (
        <Card className="space-y-4 border-primary/30 p-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-[16px] font-semibold text-on-surface">
                {userDetailTitle}
              </h2>
              {userDetailQuery.data && (
                <p className="mt-0.5 text-[12px] text-on-surface-muted">
                  Role: {userDetailQuery.data.role} ·{' '}
                  {userDetailQuery.data.emailVerifiedAt
                    ? 'Email verified'
                    : 'Email unverified'}{' '}
                  · Joined{' '}
                  {new Date(userDetailQuery.data.createdAt).toLocaleDateString()}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2">
              {userDetailQuery.isError && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void userDetailQuery.refetch()}
                >
                  Retry
                </Button>
              )}
              {userDetailQuery.data &&
                userDetailQuery.data.id !== currentUser.id && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={revokeSessionsMutation.isPending}
                    onClick={() =>
                      revokeSessionsMutation.mutate(userDetailQuery.data.id)
                    }
                  >
                    {revokeSessionsMutation.isPending
                      ? 'Revoking...'
                      : 'Force Sign-Out Sessions'}
                  </Button>
                )}
              <button
                type="button"
                aria-label="Close user detail"
                onClick={() => setSelectedUserId(null)}
                className="rounded p-1 text-on-surface-muted hover:bg-surface-muted hover:text-on-surface"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {userDetailQuery.isError && (
            <div
              role="alert"
              className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
            >
              {userDetailQuery.error instanceof Error
                ? userDetailQuery.error.message
                : 'Failed to load user details.'}
            </div>
          )}

          {userDetailQuery.data && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
                  Domains ({userDetailQuery.data.domains.length})
                </h3>
                {userDetailQuery.data.domains.length === 0 ? (
                  <p className="mt-1.5 text-[12px] text-on-surface-muted">
                    None
                  </p>
                ) : (
                  <ul className="mt-1.5 space-y-1 text-[12px]">
                    {userDetailQuery.data.domains.map((d) => (
                      <li
                        key={d.id}
                        className="flex justify-between rounded bg-surface-subtle px-2.5 py-1.5"
                      >
                        <span className="font-medium text-on-surface">
                          {d.name}
                        </span>
                        <span className="font-mono text-on-surface-muted">
                          {d.verifiedAt ? 'VERIFIED' : 'PENDING'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
                  Active Sessions ({userDetailQuery.data.activeSessions.length})
                </h3>
                {userDetailQuery.data.activeSessions.length === 0 ? (
                  <p className="mt-1.5 text-[12px] text-on-surface-muted">
                    No active sessions
                  </p>
                ) : (
                  <ul className="mt-1.5 space-y-1 text-[12px]">
                    {userDetailQuery.data.activeSessions.map((s) => (
                      <li
                        key={s.id}
                        className="rounded bg-surface-subtle px-2.5 py-1.5 text-on-surface-subtle"
                      >
                        <p className="truncate font-mono text-[11px]">
                          {s.userAgent || 'Unknown browser'}
                        </p>
                        <p className="text-[11px] text-on-surface-muted">
                          Last seen:{' '}
                          {s.lastSeenAt
                            ? new Date(s.lastSeenAt).toLocaleString()
                            : new Date(s.createdAt).toLocaleString()}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </Card>
      )}

      {/* Search & Role Filter Bar */}
      <Card className="flex flex-wrap items-center justify-between gap-4 p-4">
        <div className="flex flex-1 flex-wrap items-center gap-3">
          <div className="relative flex min-w-[220px] max-w-md flex-1 items-center">
            <Search
              className="pointer-events-none absolute left-3 h-4 w-4 text-on-surface-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              aria-label="Search users by email or name"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search users by email or name..."
              className="w-full rounded-lg border border-outline bg-surface py-2 pl-9 pr-4 text-[13px] text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:outline-none"
            />
          </div>
          <select
            aria-label="Filter by platform role"
            value={roleFilter}
            onChange={(e) => {
              setRoleFilter(e.target.value as 'ALL' | 'ADMIN' | 'USER');
              setPage(1);
            }}
            className="rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] text-on-surface"
          >
            <option value="ALL">All Roles</option>
            <option value="ADMIN">ADMIN</option>
            <option value="USER">USER</option>
          </select>
          {(search || roleFilter !== 'ALL') && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setRoleFilter('ALL');
                setPage(1);
              }}
              className="rounded-lg px-3 py-1.5 text-[12px] font-semibold text-on-surface-subtle hover:bg-surface-subtle hover:text-on-surface cursor-pointer"
            >
              Clear filters
            </button>
          )}
        </div>
      </Card>

      {/* Users Table */}
      <Card id="users-table" className="overflow-hidden p-0">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase tracking-wide text-on-surface-muted">
                <th scope="col" className="px-6 py-3">
                  Email
                </th>
                <th scope="col" className="px-4 py-3">
                  Name
                </th>
                <th scope="col" className="px-4 py-3">
                  Platform Role
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Domains
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Last Login
                </th>
                <th scope="col" className="px-6 py-3 text-right">
                  Detail
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-subtle text-[13px]">
              {usersTableBody}
            </tbody>
          </table>
        </div>

        <Pagination
          page={page}
          limit={20}
          total={totalUsers}
          onPageChange={setPage}
          isLoading={usersQuery.isFetching}
        />
      </Card>
    </>
  );
}
