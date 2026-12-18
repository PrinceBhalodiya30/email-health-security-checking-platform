'use client';

import { roleLabel } from '@/features/workspaces/role-labels';
import { WorkspaceSettingsLayout } from '@/features/workspaces/components/workspace-settings-layout';
import { Field, Input, Select } from '@/components/ui/field';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { Button, getButtonClassName } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page-header';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Card } from '@/components/ui/card';
import { SkeletonRows } from '@/components/ui/skeleton';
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
    <WorkspaceSettingsLayout>
      <WorkspaceTeamContent />
    </WorkspaceSettingsLayout>
  );
}

const DOMAIN_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function validateInviteEmail(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'Please enter an email address.';
  if (trimmed.length > 254 || /\s/.test(trimmed)) {
    return 'Please enter a valid email address (for example, teammate@company.com).';
  }
  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    return 'Please enter a valid email address (for example, teammate@company.com).';
  }
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  const labels = domain.split('.');
  const tld = labels.at(-1) ?? '';
  const validDomain =
    labels.length >= 2 &&
    labels.every((label) => DOMAIN_LABEL_REGEX.test(label)) &&
    tld.length >= 2 &&
    !/^\d+$/.test(tld);
  if (local.includes('@') || !validDomain) {
    return 'Please enter a valid email address (for example, teammate@company.com).';
  }
  return null;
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
  const [revokeTarget, setRevokeTarget] = useState<Invitation | null>(null);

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
      setRevokeTarget(null);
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
      setMemberNotice(`Member role updated to ${roleLabel(res.role)}.`);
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
      <div className="mt-4"><SkeletonRows rows={3} label="Loading members" /></div>
    );
  } else if (membersQuery.isError) {
    membersContent = (
      <p role="alert" className="mt-4 text-body-sm text-error">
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
              <p className="text-body-sm font-medium text-on-surface">{member.name || member.email}</p>
              <p className="text-caption text-on-surface-muted">{member.email}</p>
            </div>
            {canManageTeam &&
            member.role !== 'OWNER' &&
            (workspaceRole === 'OWNER' || member.role !== 'ADMIN') ? (
              <Select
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
                className="w-auto"
              >
                {workspaceRole === 'OWNER' && <option value="ADMIN">Admin</option>}
                <option value="MEMBER">Member</option>
                <option value="VIEWER">Viewer</option>
              </Select>
            ) : (
              <span className="text-caption font-semibold text-on-surface">{roleLabel(member.role)}</span>
            )}
          </div>
        ))}
      </div>
    );
  }

  let invitationsContent: React.ReactNode;
  if (invitationsQuery.isLoading) {
    invitationsContent = (
      <div className="mt-4"><SkeletonRows rows={2} label="Loading invitations" /></div>
    );
  } else if (invitationsQuery.isError) {
    invitationsContent = (
      <Alert variant="error" className="mt-4">
        Could not load invitations.{' '}
        <Button size="sm" variant="secondary" onClick={() => void invitationsQuery.refetch()}>
          Try again
        </Button>
      </Alert>
    );
  } else if (invitationsQuery.data?.length === 0) {
    invitationsContent = (
      <p className="mt-4 text-body-sm text-on-surface-muted">No invitations have been sent.</p>
    );
  } else {
    invitationsContent = (
      <div className="mt-4 divide-y divide-outline-subtle">
        {invitationsQuery.data?.map((invitation) => (
          <div key={invitation.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0">
            <div>
              <p className="text-body-sm font-medium text-on-surface">{invitation.email}</p>
              <p className="text-caption text-on-surface-muted">{roleLabel(invitation.role)} · {invitation.status.toLowerCase()}</p>
            </div>
            {invitation.status === 'PENDING' && (
              <Button
                variant="secondary"
                size="sm"
                disabled={revokeMutation.isPending}
                onClick={() => {
                  revokeMutation.reset();
                  setRevokeTarget(invitation);
                }}
              >
                Revoke
              </Button>
            )}
          </div>
        ))}
      </div>
    );
  }

  let revokeDescription = '';
  if (revokeTarget) {
    const retryNote = revokeMutation.isError
      ? ' The last attempt failed, please try again.'
      : '';
    revokeDescription = `Revoke the invitation sent to ${revokeTarget.email}? They will no longer be able to join with that link.${retryNote}`;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumbs={[
          { label: 'Clients', href: '/dashboard/clients' },
          { label: workspaceQuery.data?.name ?? 'Workspace' },
          { label: 'Team' },
        ]}
        title={`${workspaceQuery.data?.name ?? 'Workspace'} team`}
        description="Manage members and pending invitations."
        actions={
          <Link
            href={`/dashboard/workspaces/${workspaceId}/branding`}
            className={getButtonClassName('secondary', 'sm')}
          >
            Report branding
          </Link>
        }
      />

      {canManageTeam && (
        <Card>
          <h2 className="text-h3 font-semibold text-on-surface">Invite member</h2>
          <form
            noValidate
            className="mt-4 grid gap-3 sm:grid-cols-[1fr_180px_auto] sm:items-end"
            onSubmit={(event) => {
              event.preventDefault();
              const validationError = validateInviteEmail(email);
              if (validationError) {
                setError(validationError);
                return;
              }
              setError(null);
              inviteMutation.mutate();
            }}
          >
            <Field label="Email address">
              <Input
                type="email"
                required
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (error) setError(null);
                }}
                placeholder="teammate@example.com"
                maxLength={254}
              />
            </Field>
            <Field label="Role">
              <Select
                value={inviteRole}
                onChange={(event) => setInviteRole(event.target.value as 'ADMIN' | 'MEMBER' | 'VIEWER')}
              >
                {workspaceRole === 'OWNER' && <option value="ADMIN">Admin</option>}
                <option value="MEMBER">Member</option>
                <option value="VIEWER">Viewer</option>
              </Select>
            </Field>
            <Button type="submit" disabled={!email.trim() || inviteMutation.isPending}>
              {inviteMutation.isPending ? 'Sending...' : 'Send invite'}
            </Button>
          </form>
          {error && <p role="alert" className="mt-3 text-body-sm text-error">{error}</p>}
        </Card>
      )}

      <Card>
        <h2 className="text-h3 font-semibold text-on-surface">Members</h2>
        {memberNotice && (
          <p role="status" aria-live="polite" className="mt-3 text-body-sm font-medium text-pass">
            {memberNotice}
          </p>
        )}
        {memberError && (
          <p role="alert" className="mt-3 text-body-sm text-error">
            {memberError}
          </p>
        )}
        {membersContent}
      </Card>

      {canManageTeam && (
        <Card>
          <h2 className="text-h3 font-semibold text-on-surface">Invitations</h2>
          {invitationsContent}
        </Card>
      )}
      <ConfirmDialog
        open={revokeTarget !== null}
        title="Revoke invitation"
        description={revokeDescription}
        confirmLabel="Revoke invitation"
        isPending={revokeMutation.isPending}
        onCancel={() => setRevokeTarget(null)}
        onConfirm={() => {
          if (revokeTarget) revokeMutation.mutate(revokeTarget.id);
        }}
      />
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
