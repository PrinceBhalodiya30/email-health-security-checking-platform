'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ApiError, apiRequest } from '@/lib/api/client';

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
    <WorkspaceTeamContent />
  );
}

function WorkspaceTeamContent() {
  const params = useParams<{ workspaceId: string }>();
  const workspaceId = params.workspaceId;
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'ADMIN' | 'MEMBER' | 'VIEWER'>('MEMBER');
  const [error, setError] = useState<string | null>(null);
  const [memberNotice, setMemberNotice] = useState<string | null>(null);
  const [memberError, setMemberError] = useState<string | null>(null);

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), 5000);
    return () => clearTimeout(timer);
  }, [error]);

  useEffect(() => {
    if (!memberNotice) return;
    const timer = setTimeout(() => setMemberNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [memberNotice]);

  useEffect(() => {
    if (!memberError) return;
    const timer = setTimeout(() => setMemberError(null), 5000);
    return () => clearTimeout(timer);
  }, [memberError]);
  const [pendingRoleChange, setPendingRoleChange] = useState<{
    userId: string;
    email: string;
    currentRole: WorkspaceRole;
    nextRole: WorkspaceRole;
  } | null>(null);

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
    onSuccess: async (res) => {
      setPendingRoleChange(null);
      setMemberError(null);
      setMemberNotice(`Member role updated to ${res.role}.`);
      await queryClient.invalidateQueries({ queryKey: ['workspace-members', workspaceId] });
    },
    onError: (err) => {
      setPendingRoleChange(null);
      setMemberNotice(null);
      setMemberError(err instanceof Error ? err.message : 'Could not update member role.');
    },
  });

  const workspaceRole = workspaceQuery.data?.role;
  const canManageTeam = workspaceRole === 'OWNER' || workspaceRole === 'ADMIN';

  let membersContent: React.ReactNode;
  if (membersQuery.isLoading) {
    membersContent = (
      <p className="mt-4 text-[13px] text-on-surface-muted">Loading members...</p>
    );
  } else if (membersQuery.isError) {
    membersContent = (
      <p role="alert" className="mt-4 text-[13px] text-error">
        {membersQuery.error instanceof ApiError && membersQuery.error.statusCode === 403
          ? 'Only workspace owners and admins can view the member list.'
          : 'Could not load workspace members.'}
      </p>
    );
  } else {
    membersContent = (
      <div className="mt-4 divide-y divide-outline-subtle">
        {membersQuery.data?.map((member) => (
          <div key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0">
            <div>
              <p className="text-[13px] font-medium text-on-surface">{member.name || member.email}</p>
              <p className="text-[12px] text-on-surface-muted">{member.email}</p>
            </div>
            {canManageTeam &&
            member.role !== 'OWNER' &&
            (workspaceRole === 'OWNER' || member.role !== 'ADMIN') ? (
              <select
                aria-label={`Role for ${member.email}`}
                value={member.role}
                disabled={roleMutation.isPending}
                onChange={(event) => {
                  const nextRole = event.target.value as WorkspaceRole;
                  if (nextRole === member.role) return;
                  setMemberNotice(null);
                  setMemberError(null);
                  setPendingRoleChange({
                    userId: member.id,
                    email: member.email,
                    currentRole: member.role,
                    nextRole,
                  });
                }}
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
    );
  }

  let invitationsContent: React.ReactNode;
  if (invitationsQuery.isLoading) {
    invitationsContent = (
      <p className="mt-4 text-[13px] text-on-surface-muted">Loading invitations...</p>
    );
  } else if (invitationsQuery.data?.length === 0) {
    invitationsContent = (
      <p className="mt-4 text-[13px] text-on-surface-muted">No invitations have been sent.</p>
    );
  } else {
    invitationsContent = (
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
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[24px] font-bold sm:text-[28px] text-on-surface">
          {workspaceQuery.data?.name ?? 'Workspace'} team
        </h1>
        <p className="mt-1 text-[14px] text-on-surface-subtle">Manage members and pending invitations.</p>
        <Link
          href={`/dashboard/workspaces/${workspaceId}/branding`}
          className="mt-2 inline-block text-[13px] text-primary hover:underline"
        >
          Report branding
        </Link>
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
        {memberNotice && (
          <p role="status" aria-live="polite" className="mt-3 text-[13px] font-medium text-pass">
            {memberNotice}
          </p>
        )}
        {memberError && (
          <p role="alert" className="mt-3 text-[13px] text-error">
            {memberError}
          </p>
        )}
        {membersContent}
      </Card>

      {canManageTeam && (
        <Card>
          <h2 className="text-[17px] font-semibold text-on-surface">Invitations</h2>
          {invitationsContent}
        </Card>
      )}
      <ConfirmDialog
        open={Boolean(pendingRoleChange)}
        title="Change member role"
        description={
          pendingRoleChange
            ? `Change workspace role for ${pendingRoleChange.email} from ${pendingRoleChange.currentRole} to ${pendingRoleChange.nextRole}?`
            : ''
        }
        confirmLabel="Update role"
        variant="primary"
        isPending={roleMutation.isPending}
        onCancel={() => setPendingRoleChange(null)}
        onConfirm={() => {
          if (!pendingRoleChange) return;
          roleMutation.mutate({
            userId: pendingRoleChange.userId,
            role: pendingRoleChange.nextRole,
          });
        }}
      />
    </div>
  );
}
