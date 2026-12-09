'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { DashboardShell } from '@/components/layout/dashboard-shell';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { apiRequest } from '@/lib/api/client';

type WorkspaceRole = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';

interface WorkspaceDetail {
  id: string;
  name: string;
  role: WorkspaceRole;
}

interface Member {
  id: string;
  email: string;
  name: string | null;
  role: WorkspaceRole;
  joinedAt: string;
}

interface Invitation {
  id: string;
  email: string;
  role: Exclude<WorkspaceRole, 'OWNER'>;
  status: 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED';
  expiresAt: string;
  createdAt: string;
}

export default function WorkspaceTeamPage() {
  return (
    <DashboardShell>
      {() => <WorkspaceTeamContent />}
    </DashboardShell>
  );
}

function WorkspaceTeamContent() {
  const params = useParams<{ workspaceId: string }>();
  const workspaceId = params.workspaceId;
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'ADMIN' | 'MEMBER' | 'VIEWER'>('MEMBER');
  const [error, setError] = useState<string | null>(null);

  const workspaceQuery = useQuery({
    queryKey: ['workspace', workspaceId],
    queryFn: () => apiRequest<WorkspaceDetail>(`/workspaces/${workspaceId}`),
  });
  const membersQuery = useQuery({
    queryKey: ['workspace-members', workspaceId],
    queryFn: () => apiRequest<Member[]>(`/workspaces/${workspaceId}/members`),
  });
  const invitationsQuery = useQuery({
    queryKey: ['workspace-invitations', workspaceId],
    queryFn: () => apiRequest<Invitation[]>(`/workspaces/${workspaceId}/invitations`),
  });

  const inviteMutation = useMutation({
    mutationFn: () =>
      apiRequest<Invitation>(`/workspaces/${workspaceId}/invitations`, {
        method: 'POST',
        body: { email, role: inviteRole },
      }),
    onSuccess: async () => {
      setEmail('');
      setError(null);
      await queryClient.invalidateQueries({ queryKey: ['workspace-invitations', workspaceId] });
    },
    onError: (inviteError) =>
      setError(inviteError instanceof Error ? inviteError.message : 'Could not send invitation.'),
  });

  const revokeMutation = useMutation({
    mutationFn: (invitationId: string) =>
      apiRequest<{ revoked: true }>(
        `/workspaces/${workspaceId}/invitations/${invitationId}/revoke`,
        { method: 'POST' },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['workspace-invitations', workspaceId] });
    },
  });

  const roleMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: WorkspaceRole }) =>
      apiRequest<{ userId: string; role: WorkspaceRole }>(
        `/workspaces/${workspaceId}/members/${userId}`,
        { method: 'PATCH', body: { role } },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['workspace-members', workspaceId] });
    },
  });

  const workspaceRole = workspaceQuery.data?.role;
  const canManageTeam = workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-bold text-on-surface">
          {workspaceQuery.data?.name ?? 'Workspace'} team
        </h1>
        <p className="mt-1 text-[14px] text-on-surface-subtle">Manage members and pending invitations.</p>
      </div>

      {canManageTeam && (
        <Card>
          <h2 className="text-[17px] font-semibold text-on-surface">Invite member</h2>
          <form
            className="mt-4 grid gap-3 sm:grid-cols-[1fr_180px_auto]"
            onSubmit={(event) => {
              event.preventDefault();
              if (email.trim()) inviteMutation.mutate();
            }}
          >
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="teammate@example.com"
              maxLength={254}
              className="h-11 min-w-0 rounded-lg border border-outline bg-surface px-3 text-[14px] text-on-surface"
            />
            <select
              value={inviteRole}
              onChange={(event) => setInviteRole(event.target.value as 'ADMIN' | 'MEMBER' | 'VIEWER')}
              className="h-11 rounded-lg border border-outline bg-surface px-3 text-[13px] text-on-surface"
            >
              {workspaceRole === 'OWNER' && <option value="ADMIN">Admin</option>}
              <option value="MEMBER">Member</option>
              <option value="VIEWER">Viewer</option>
            </select>
            <Button type="submit" disabled={!email.trim() || inviteMutation.isPending}>
              {inviteMutation.isPending ? 'Sending...' : 'Send invite'}
            </Button>
          </form>
          {error && <p role="alert" className="mt-3 text-[13px] text-error">{error}</p>}
        </Card>
      )}

      <Card>
        <h2 className="text-[17px] font-semibold text-on-surface">Members</h2>
        {membersQuery.isLoading ? (
          <p className="mt-4 text-[13px] text-on-surface-muted">Loading members...</p>
        ) : membersQuery.isError ? (
          <p role="alert" className="mt-4 text-[13px] text-error">Could not load workspace members.</p>
        ) : (
          <div className="mt-4 divide-y divide-outline-subtle">
            {membersQuery.data?.map((member) => (
              <div key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0">
                <div>
                  <p className="text-[13px] font-medium text-on-surface">{member.name || member.email}</p>
                  <p className="text-[12px] text-on-surface-muted">{member.email}</p>
                </div>
                {canManageTeam && member.role !== 'OWNER' ? (
                  <select
                    value={member.role}
                    disabled={roleMutation.isPending}
                    onChange={(event) => roleMutation.mutate({ userId: member.id, role: event.target.value as WorkspaceRole })}
                    className="h-11 rounded-lg border border-outline bg-surface px-3 text-[13px] text-on-surface"
                  >
                    {workspaceRole === 'OWNER' && <option value="ADMIN">Admin</option>}
                    <option value="MEMBER">Member</option>
                    <option value="VIEWER">Viewer</option>
                  </select>
                ) : (
                  <span className="text-[12px] font-semibold text-on-surface">{member.role}</span>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      {canManageTeam && (
        <Card>
          <h2 className="text-[17px] font-semibold text-on-surface">Invitations</h2>
          {invitationsQuery.isLoading ? (
            <p className="mt-4 text-[13px] text-on-surface-muted">Loading invitations...</p>
          ) : invitationsQuery.data?.length === 0 ? (
            <p className="mt-4 text-[13px] text-on-surface-muted">No invitations have been sent.</p>
          ) : (
            <div className="mt-4 divide-y divide-outline-subtle">
              {invitationsQuery.data?.map((invitation) => (
                <div key={invitation.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0">
                  <div>
                    <p className="text-[13px] font-medium text-on-surface">{invitation.email}</p>
                    <p className="text-[12px] text-on-surface-muted">{invitation.role} · {invitation.status}</p>
                  </div>
                  {invitation.status === 'PENDING' && (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={revokeMutation.isPending}
                      onClick={() => revokeMutation.mutate(invitation.id)}
                    >
                      Revoke
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
