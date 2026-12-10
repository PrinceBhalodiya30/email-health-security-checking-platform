'use client';

import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { DashboardShell } from '@/components/layout/dashboard-shell';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { apiRequest } from '@/lib/api/client';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';

interface WorkspaceItem {
  id: string;
  name: string;
  workspaceType: 'PERSONAL' | 'CLIENT';
  role: 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
  isActive: boolean;
}

interface WorkspaceOverview {
  domainCount: number;
  averageHealthScore: number | null;
  urgentFixes: number;
  unreadAlerts: number;
}

export default function ClientsPage() {
  return (
    <DashboardShell>
      {({ user }) => <ClientsContent userId={user.id} />}
    </DashboardShell>
  );
}

function ClientsContent({ userId }: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const { isViewer } = useActiveWorkspace();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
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
          <h1 className="text-[28px] font-bold text-on-surface">Clients</h1>
          <p className="mt-1 text-[14px] text-on-surface-subtle">
            Manage separate workspaces and teams.
          </p>
        </div>
      </div>

      {!isViewer && (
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
      )}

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
                {(client.role === 'OWNER' || client.role === 'ADMIN') && (
                  <Link
                    href={`/dashboard/workspaces/${client.id}/team`}
                    className="mt-4 inline-flex min-h-11 items-center rounded-lg border border-outline px-3 py-2 text-[13px] font-semibold text-on-surface hover:bg-surface-muted"
                  >
                    Manage team
                  </Link>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
