'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search } from 'lucide-react';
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
  organisationCount: number;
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
  } | null>(null);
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
    mutationFn: ({ userId, role }: { userId: string; role: 'USER' | 'ADMIN' }) =>
      apiRequest(`/admin/users/${userId}/role`, {
        method: 'PATCH',
        body: { role },
      }),
    onMutate: () => {
      setErrMsg(null);
      setStatusMsg(null);
    },
    onSuccess: () => {
      setErrMsg(null);
      setStatusMsg('User platform role updated.');
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (err: unknown) => {
      setStatusMsg(null);
      setErrMsg(
        err instanceof Error ? err.message : 'Unable to update user role.',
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
          colSpan={5}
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
          colSpan={5}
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
          {u.email}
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
              })
            }
            className="rounded border border-outline bg-surface px-3 py-1.5 font-mono text-[12px] font-semibold text-on-surface disabled:opacity-60"
          >
            <option value="ADMIN">ADMIN</option>
            <option value="USER">USER</option>
          </select>
        </td>
        <td className="whitespace-nowrap px-4 py-4 text-right font-mono text-[12px] tabular-nums text-on-surface">
          {u.organisationCount}
        </td>
        <td className="whitespace-nowrap px-6 py-4 text-right tabular-nums text-on-surface-muted">
          {u.lastLoginAt
            ? new Date(u.lastLoginAt).toLocaleString()
            : 'Never'}
        </td>
      </tr>
    ));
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
        <Card className="flex flex-wrap items-center justify-between gap-3 border-warn/40 bg-warn-container/40 p-4">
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
                });
              }}
            >
              Confirm
            </Button>
          </div>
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
                  Organisations
                </th>
                <th scope="col" className="px-6 py-3 text-right">
                  Last Login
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
