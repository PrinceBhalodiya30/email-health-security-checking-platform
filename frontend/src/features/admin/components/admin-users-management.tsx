'use client';

import { useDebouncedValue } from '@/lib/hooks/use-debounced-value';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ClearFiltersButton } from '@/components/ui/clear-filters-button';
import { Pagination } from '@/components/ui/pagination';
import { AuthUser } from '@/features/auth/use-auth';
import { apiRequest } from '@/lib/api/client';
import { TypedConfirmDialog } from './typed-confirm-dialog';

export interface AdminUserItem {
  id: string;
  email: string;
  name: string | null;
  companyName: string | null;
  role: 'USER' | 'ADMIN';
  status?: 'ACTIVE' | 'SUSPENDED';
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
  status?: 'ACTIVE' | 'SUSPENDED';
  suspendedReason?: string | null;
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
  const debouncedSearch = useDebouncedValue(search);
  const [roleFilter, setRoleFilter] = useState<'ALL' | 'ADMIN' | 'USER'>('ALL');
  const [page, setPage] = useState(1);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [roleChangeOpen, setRoleChangeOpen] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState('');
  const [roleReason, setRoleReason] = useState('');

  useEffect(() => {
    setRoleChangeOpen(false);
    setConfirmEmail('');
    setRoleReason('');
  }, [selectedUserId]);

  useEffect(() => {
    if (!statusMsg) return;
    const timer = setTimeout(() => setStatusMsg(null), 4000);
    return () => clearTimeout(timer);
  }, [statusMsg]);

  const usersQuery = useQuery({
    queryKey: ['admin-users', debouncedSearch, roleFilter, page],
    queryFn: () => {
      const params = new URLSearchParams({
        limit: '20',
        page: String(page),
      });
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
      if (roleFilter !== 'ALL') params.set('role', roleFilter);
      return apiRequest<{ items: AdminUserItem[]; total: number }>(
        `/admin/users?${params.toString()}`,
      );
    },
  });

  const userDetailQuery = useQuery({
    queryKey: ['admin-user-detail', selectedUserId],
    enabled: Boolean(selectedUserId),
    queryFn: () =>
      apiRequest<AdminUserDetail>(`/admin/users/${selectedUserId}`),
  });

  const [suspendOpen, setSuspendOpen] = useState(false);
  const [suspendError, setSuspendError] = useState<string | null>(null);
  const suspendMutation = useMutation({
    mutationFn: ({ userId, reason }: { userId: string; reason: string }) =>
      apiRequest(`/admin/users/${userId}/suspend`, { method: 'POST', body: { reason } }),
    onSuccess: () => {
      setSuspendOpen(false);
      setSuspendError(null);
      setStatusMsg('Account suspended: sessions revoked and monitors paused.');
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-user-detail'] });
    },
    onError: (err: unknown) =>
      setSuspendError(err instanceof Error ? err.message : 'Unable to suspend account.'),
  });
  const reactivateMutation = useMutation({
    mutationFn: (userId: string) =>
      apiRequest(`/admin/users/${userId}/reactivate`, { method: 'POST', body: {} }),
    onSuccess: () => {
      setStatusMsg('Account reactivated. Monitors stay paused until the owner re-enables them.');
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-user-detail'] });
    },
    onError: (err: unknown) =>
      setStatusMsg(err instanceof Error ? err.message : 'Unable to reactivate account.'),
  });
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteUserMutation = useMutation({
    mutationFn: ({
      userId,
      reason,
      confirmEmail,
    }: {
      userId: string;
      reason: string;
      confirmEmail: string;
    }) =>
      apiRequest(`/admin/users/${userId}`, {
        method: 'DELETE',
        body: { reason, confirmEmail },
      }),
    onSuccess: () => {
      setDeleteOpen(false);
      setDeleteError(null);
      setStatusMsg('Account erased and sessions revoked.');
      setSelectedUserId(null);
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (err: unknown) =>
      setDeleteError(err instanceof Error ? err.message : 'Unable to delete account.'),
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

  const changeRoleMutation = useMutation({
    mutationFn: (input: {
      userId: string;
      role: 'USER' | 'ADMIN';
      reason: string;
    }) =>
      apiRequest<{ id: string; role: 'USER' | 'ADMIN' }>(
        `/admin/users/${input.userId}/role`,
        {
          method: 'PATCH',
          body: { role: input.role, reason: input.reason },
        },
      ),
    onSuccess: (res) => {
      setErrMsg(null);
      setRoleChangeOpen(false);
      setConfirmEmail('');
      setRoleReason('');
      setStatusMsg(`Platform role updated to ${res.role}.`);
      void queryClient.invalidateQueries({ queryKey: ['admin-user-detail'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (err: unknown) => {
      setStatusMsg(null);
      setErrMsg(
        err instanceof Error ? err.message : 'Unable to change platform role.',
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
        <td className="px-6 py-4 font-mono text-[12px] text-on-surface">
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
        <td className="px-4 py-4 text-on-surface">
          {u.name || '—'}
        </td>
        <td className="px-4 py-4">
          <span
            className={`inline-flex rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase ${
              u.role === 'ADMIN'
                ? 'bg-primary-container text-on-primary-container'
                : 'bg-surface-muted text-on-surface-subtle'
            }`}
          >
            {u.role}
          </span>
          {u.status === 'SUSPENDED' && (
            <span className="ml-2 inline-flex rounded-full bg-error-container px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase text-on-error-container">
              Suspended
            </span>
          )}
        </td>
        <td className="px-4 py-4 text-right font-mono text-[12px] tabular-nums text-on-surface">
          {u.domainCount}
        </td>
        <td className="px-4 py-4 text-right tabular-nums text-on-surface-muted">
          {u.lastLoginAt
            ? new Date(u.lastLoginAt).toLocaleString()
            : 'Never'}
        </td>
        <td className="px-6 py-4 text-right">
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

      <TypedConfirmDialog
        open={suspendOpen && Boolean(userDetailQuery.data)}
        title={`Suspend account: ${userDetailQuery.data?.email ?? ''}`}
        description="Blocks every sign-in method, signs the user out everywhere and pauses their monitors. Their data is kept. You can reactivate later; monitors stay paused until the owner re-enables them."
        confirmLabel="Suspend account"
        pending={suspendMutation.isPending}
        error={suspendError}
        onCancel={() => setSuspendOpen(false)}
        onConfirm={({ reason }) =>
          userDetailQuery.data &&
          suspendMutation.mutate({ userId: userDetailQuery.data.id, reason })
        }
      />

      <TypedConfirmDialog
        open={deleteOpen && Boolean(userDetailQuery.data)}
        title={`Delete account: ${userDetailQuery.data?.email ?? ''}`}
        description="Anonymises the user's personal data, revokes all sessions and removes data only they can access. This cannot be undone. The last platform admin cannot be deleted."
        confirmLabel="Delete account"
        expectedText={userDetailQuery.data?.email}
        expectedLabel="Type the user's email to confirm"
        pending={deleteUserMutation.isPending}
        error={deleteError}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={({ reason, typed }) =>
          userDetailQuery.data &&
          deleteUserMutation.mutate({
            userId: userDetailQuery.data.id,
            reason,
            confirmEmail: typed,
          })
        }
      />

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
                  {userDetailQuery.data.status === 'SUSPENDED'
                    ? `SUSPENDED${userDetailQuery.data.suspendedReason ? ` (${userDetailQuery.data.suspendedReason})` : ''} · `
                    : ''}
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
                    onClick={() => {
                      if (
                        window.confirm(
                          `Force sign-out all sessions for ${userDetailQuery.data.email}?`,
                        )
                      ) {
                        revokeSessionsMutation.mutate(userDetailQuery.data.id);
                      }
                    }}
                  >
                    {revokeSessionsMutation.isPending
                      ? 'Revoking...'
                      : 'Force Sign-Out Sessions'}
                  </Button>
                )}
              {userDetailQuery.data &&
                userDetailQuery.data.id !== currentUser.id &&
                (userDetailQuery.data.status === 'SUSPENDED' ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={reactivateMutation.isPending}
                    onClick={() => reactivateMutation.mutate(userDetailQuery.data.id)}
                  >
                    {reactivateMutation.isPending ? 'Reactivating...' : 'Reactivate'}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setSuspendError(null);
                      setSuspendOpen(true);
                    }}
                  >
                    Suspend
                  </Button>
                ))}
              {userDetailQuery.data &&
                userDetailQuery.data.id !== currentUser.id && (
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      setDeleteError(null);
                      setDeleteOpen(true);
                    }}
                  >
                    Delete account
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

          {userDetailQuery.data &&
            userDetailQuery.data.id !== currentUser.id &&
            (() => {
              const target = userDetailQuery.data;
              const promoting = target.role !== 'ADMIN';
              const nextRole = promoting ? 'ADMIN' : 'USER';
              const unverified = promoting && !target.emailVerifiedAt;
              const reasonOk = roleReason.trim().length >= 5;
              const emailOk =
                confirmEmail.trim().toLowerCase() === target.email.toLowerCase();
              return (
                <section
                  aria-label="Danger zone"
                  className="rounded-lg border border-error/40 bg-error-container/20 p-4"
                >
                  <h3 className="text-[12px] font-semibold uppercase tracking-wide text-error">
                    Danger zone
                  </h3>
                  <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
                    <div className="max-w-xl">
                      <p className="text-[13px] font-medium text-on-surface">
                        {promoting
                          ? 'Grant platform admin access'
                          : 'Remove platform admin access'}
                      </p>
                      <p className="mt-0.5 text-[12px] text-on-surface-muted">
                        {promoting
                          ? 'Platform admins can view all customer data, change roles and force sign-outs. This action is recorded in the audit log.'
                          : 'This user will lose all admin console access. This action is recorded in the audit log.'}
                      </p>
                      {unverified && (
                        <p className="mt-1 text-[12px] text-error">
                          This user has not verified their email, so they cannot
                          be made an admin.
                        </p>
                      )}
                    </div>
                    {!roleChangeOpen && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={unverified}
                        onClick={() => setRoleChangeOpen(true)}
                      >
                        {promoting ? 'Make platform admin…' : 'Remove admin role…'}
                      </Button>
                    )}
                  </div>

                  {roleChangeOpen && !unverified && (
                    <div className="mt-3 space-y-3 border-t border-error/30 pt-3">
                      <label className="block text-[12px] text-on-surface">
                        Reason (required, recorded in audit log)
                        <input
                          type="text"
                          value={roleReason}
                          onChange={(e) => setRoleReason(e.target.value)}
                          maxLength={200}
                          className="mt-1 w-full rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] text-on-surface focus:border-primary focus:outline-none"
                        />
                      </label>
                      <label className="block text-[12px] text-on-surface">
                        Type <strong>{target.email}</strong> to confirm
                        <input
                          type="text"
                          value={confirmEmail}
                          onChange={(e) => setConfirmEmail(e.target.value)}
                          autoComplete="off"
                          className="mt-1 w-full rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] text-on-surface focus:border-primary focus:outline-none"
                        />
                      </label>
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          disabled={
                            !emailOk ||
                            !reasonOk ||
                            changeRoleMutation.isPending
                          }
                          onClick={() =>
                            changeRoleMutation.mutate({
                              userId: target.id,
                              role: nextRole,
                              reason: roleReason.trim(),
                            })
                          }
                        >
                          {changeRoleMutation.isPending
                            ? 'Saving...'
                            : promoting
                              ? 'Confirm: grant admin'
                              : 'Confirm: remove admin'}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setRoleChangeOpen(false);
                            setConfirmEmail('');
                            setRoleReason('');
                          }}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}
                </section>
              );
            })()}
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
            <ClearFiltersButton
              onClick={() => {
                setSearch('');
                setRoleFilter('ALL');
                setPage(1);
              }}
            />
          )}
        </div>
      </Card>

      {/* Users Table */}
      <Card id="users-table" className="overflow-hidden p-0">
        <div className="min-[1100px]:hidden">
          {usersQuery.isLoading && (
            <p className="px-4 py-10 text-center text-on-surface-muted">Loading users...</p>
          )}
          {!usersQuery.isLoading && users.length === 0 && (
            <p className="px-4 py-10 text-center text-on-surface-muted">
              No users matched your search.
            </p>
          )}
          <ul className="divide-y divide-outline-subtle">
            {!usersQuery.isLoading &&
              users.map((u) => (
                <li key={u.id} className="space-y-2.5 p-4 text-[13px]">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-all font-mono text-[12px] text-on-surface">{u.email}</p>
                      {u.name && <p className="text-on-surface-muted">{u.name}</p>}
                    </div>
                    <Button size="sm" variant="secondary" onClick={() => setSelectedUserId(u.id)}>
                      Inspect
                    </Button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase ${
                        u.role === 'ADMIN'
                          ? 'bg-primary-container text-on-primary-container'
                          : 'bg-surface-muted text-on-surface-subtle'
                      }`}
                    >
                      {u.role}
                    </span>
                    {u.status === 'SUSPENDED' && (
                      <span className="inline-flex rounded-full bg-error-container px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase text-on-error-container">
                        Suspended
                      </span>
                    )}
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                        u.emailVerifiedAt
                          ? 'bg-pass-container text-on-pass-container'
                          : 'bg-warn-container text-on-warn-container'
                      }`}
                    >
                      {u.emailVerifiedAt ? 'Verified' : 'Unverified'}
                    </span>
                  </div>
                  <p className="text-[12px] text-on-surface-muted">
                    {u.domainCount} domain{u.domainCount === 1 ? '' : 's'} · Last login{' '}
                    {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : 'never'}
                  </p>
                </li>
              ))}
          </ul>
        </div>
        <div className="hidden overflow-x-auto min-[1100px]:block">
          <table className="fit-table w-full border-collapse text-left">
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
