'use client';

import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useCurrentUser } from '@/features/auth/current-user';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { apiRequest } from '@/lib/api/client';

interface WorkspaceItem {
  id: string;
  name: string;
  workspaceType: 'PERSONAL' | 'CLIENT';
  role: 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
  isActive: boolean;
}

interface OverviewDomain {
  id: string;
  name: string;
  healthScore: number | null;
  grade: string | null;
  isVerified: boolean;
}

interface WorkspaceOverview {
  domains: OverviewDomain[];
  domainCount: number;
  averageHealthScore: number | null;
  urgentFixes: number;
  unreadAlerts: number;
}

export default function ClientsPage() {
  const user = useCurrentUser();
  return (
    <ClientsContent userId={user.id} />
  );
}

function ClientsContent({ userId }: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), 5000);
    return () => clearTimeout(timer);
  }, [error]);
  const workspacesQuery = useQuery({
    queryKey: ['workspaces', userId],
    queryFn: () =>
      apiRequest<{ workspaces: WorkspaceItem[]; activeWorkspaceId: string | null }>(
        '/workspaces',
      ),
  });
  const createMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ id: string }>('/workspaces', {
        method: 'POST',
        body: { name },
      }),
    onSuccess: async () => {
      setName('');
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ['workspaces'] });
    },
    onError: (createError) =>
      setError(createError instanceof Error ? createError.message : 'Could not create client workspace.'),
  });

  const switchMutation = useMutation({
    mutationFn: (workspaceId: string) =>
      apiRequest<{ activeWorkspaceId: string }>(
        `/workspaces/${workspaceId}/activate`,
        { method: 'POST' },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
    },
    onError: (switchError) =>
      setError(switchError instanceof Error ? switchError.message : 'Could not switch client.'),
  });

  const deleteMutation = useMutation({
    mutationFn: (workspaceId: string) =>
      apiRequest<{ deleted: true; workspaceId: string }>(
        `/workspaces/${workspaceId}`,
        { method: 'DELETE' },
      ),
    onSuccess: async () => {
      setPendingDelete(null);
      setError(null);
      // The server clears the active workspace if it was the deleted one, so
      // refetch everything to fall back to the user's remaining workspace.
      await queryClient.invalidateQueries();
    },
    onError: (deleteError) => {
      setPendingDelete(null);
      setError(deleteError instanceof Error ? deleteError.message : 'Could not delete client.');
    },
  });

  const workspaces = workspacesQuery.data?.workspaces ?? [];
  const clients = workspaces.filter((workspace) => workspace.workspaceType === 'CLIENT');
  const overviewQueries = useQueries({
    queries: clients.map((client) => ({
      queryKey: ['workspace-overview', client.id],
      queryFn: () =>
        apiRequest<WorkspaceOverview>(`/workspaces/${client.id}/overview`),
    })),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[24px] font-bold sm:text-[28px] text-on-surface">Clients</h1>
          <p className="mt-1 text-[14px] text-on-surface-subtle">
            Manage separate workspaces and teams.
          </p>
        </div>
      </div>

      <Card>
          <h2 className="text-[17px] font-semibold text-on-surface">Create client</h2>
          <form
            className="mt-4 flex flex-col gap-3 sm:flex-row"
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim()) createMutation.mutate();
            }}
          >
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={100}
              placeholder="Client name"
              className="h-11 min-w-0 flex-1 rounded-lg border border-outline bg-surface px-3 text-[14px] text-on-surface"
            />
            <Button type="submit" disabled={!name.trim() || createMutation.isPending}>
              {createMutation.isPending ? 'Creating...' : 'Create client'}
            </Button>
          </form>
          {error && <p role="alert" className="mt-3 text-[13px] text-error">{error}</p>}
        </Card>

      {workspacesQuery.isLoading ? (
        <Card><p className="text-[13px] text-on-surface-muted">Loading clients...</p></Card>
      ) : workspacesQuery.isError ? (
        <Card><p role="alert" className="text-[13px] text-error">Could not load clients.</p></Card>
      ) : clients.length === 0 ? (
        <Card><p className="text-[13px] text-on-surface-muted">No client workspaces yet.</p></Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {clients.map((client, index) => {
            const overview = overviewQueries[index]?.data;
            const isLoading = overviewQueries[index]?.isLoading;
            return (
              <Card key={client.id}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-[17px] font-semibold text-on-surface">{client.name}</h2>
                    <p className="mt-1 text-[12px] text-on-surface-muted">{client.role}</p>
                  </div>
                  {client.isActive && (
                    <span className="rounded-full bg-pass-container px-2 py-1 text-[11px] font-semibold text-on-pass-container">Active</span>
                  )}
                </div>
                {isLoading ? (
                  <p className="mt-4 text-[13px] text-on-surface-muted">Loading metrics...</p>
                ) : (
                  <dl className="mt-4 grid grid-cols-2 gap-3 text-[12px]">
                    <div><dt className="text-on-surface-muted">Domains</dt><dd className="mt-1 font-semibold text-on-surface">{overview?.domainCount ?? '—'}</dd></div>
                    <div><dt className="text-on-surface-muted">Average score</dt><dd className="mt-1 font-semibold text-on-surface">{overview?.averageHealthScore ?? '—'}</dd></div>
                    <div><dt className="text-on-surface-muted">Urgent fixes</dt><dd className="mt-1 font-semibold text-on-surface">{overview?.urgentFixes ?? '—'}</dd></div>
                    <div><dt className="text-on-surface-muted">Unread alerts</dt><dd className="mt-1 font-semibold text-on-surface">{overview?.unreadAlerts ?? '—'}</dd></div>
                  </dl>
                )}
                {overview && overview.domains.length > 0 && (
                  <ul aria-label={`${client.name} domains`} className="mt-4 space-y-1.5">
                    {overview.domains.slice(0, 8).map((domain) => (
                      <li key={domain.id} className="flex items-center justify-between gap-2 text-[13px]">
                        <span className="min-w-0 truncate text-on-surface">{domain.name}</span>
                        <span className="shrink-0 text-[12px] font-semibold text-on-surface-muted">
                          {domain.healthScore === null
                            ? 'Not scanned'
                            : `${domain.healthScore}${domain.grade ? ` (${domain.grade})` : ''}`}
                        </span>
                      </li>
                    ))}
                    {overview.domains.length > 8 && (
                      <li className="text-[12px] text-on-surface-muted">
                        +{overview.domains.length - 8} more
                      </li>
                    )}
                  </ul>
                )}
                {overview && overview.domains.length === 0 && (
                  <p className="mt-4 text-[13px] text-on-surface-muted">No domains yet.</p>
                )}
                <div className="mt-4 flex flex-wrap gap-2">
                  {!client.isActive && (
                    <Button
                      variant="secondary"
                      disabled={switchMutation.isPending}
                      onClick={() => switchMutation.mutate(client.id)}
                    >
                      Switch to this client
                    </Button>
                  )}
                  {client.role === 'OWNER' && (
                    <Button
                      variant="secondary"
                      disabled={deleteMutation.isPending}
                      aria-label={`Delete client ${client.name}`}
                      onClick={() => setPendingDelete({ id: client.id, name: client.name })}
                      className="text-error hover:bg-error-container hover:text-on-error-container"
                    >
                      Delete client
                    </Button>
                  )}
                  {(client.role === 'OWNER' || client.role === 'ADMIN') && (
                    <Link
                      href={`/dashboard/workspaces/${client.id}/team`}
                      className="inline-flex min-h-11 items-center rounded-lg border border-outline px-3 py-2 text-[13px] font-semibold text-on-surface hover:bg-surface-muted"
                    >
                      Manage team
                    </Link>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Delete client"
        description={
          pendingDelete
            ? `Delete "${pendingDelete.name}"? Its domains, team access and reports will no longer be available and monitoring will stop. Only the workspace owner can do this.`
            : ''
        }
        confirmLabel="Delete client"
        variant="danger"
        isPending={deleteMutation.isPending}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) deleteMutation.mutate(pendingDelete.id);
        }}
      />
    </div>
  );
}
