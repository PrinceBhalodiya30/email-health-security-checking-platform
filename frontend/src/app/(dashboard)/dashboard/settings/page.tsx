'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { DashboardShell } from '@/components/layout/dashboard-shell';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { AuthUser } from '@/features/auth/use-auth';
import { apiRequest } from '@/lib/api/client';
import {
  clearPendingClaimScan,
  clearPendingInvite,
} from '@/lib/auth/scan-token-store';

interface UserSessionItem {
  id: string;
  userAgent: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  isCurrent: boolean;
}

type OrgRole = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';

interface OrgMemberItem {
  id: string;
  userId: string;
  email: string;
  name: string | null;
  role: OrgRole;
}

interface PendingInviteItem {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
}

function SettingsContent({
  user,
  activeOrgId,
}: Readonly<{ user: AuthUser; activeOrgId: string }>) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const activeMembership = user.memberships?.find(
    (m) => m.organisationId === activeOrgId,
  );
  const [name, setName] = useState(user.name ?? '');
  const [companyName, setCompanyName] = useState(user.companyName ?? '');
  const [orgNameInput, setOrgNameInput] = useState(
    activeMembership?.organisationName ?? '',
  );
  const [newOrgName, setNewOrgName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'ADMIN' | 'MEMBER' | 'VIEWER'>(
    'MEMBER',
  );
  const [pendingInvites, setPendingInvites] = useState<PendingInviteItem[]>([]);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const deleteAccount = useMutation({
    mutationFn: () =>
      apiRequest<{ deleted: true }>('/auth/me', {
        method: 'DELETE',
        skipAuthRefresh: true,
      }),
    onSuccess: async () => {
      await queryClient.cancelQueries();
      clearPendingClaimScan();
      clearPendingInvite();
      queryClient.clear();
      router.replace('/');
    },
    onError: (e: Error) => setErrMsg(e.message),
  });

  useEffect(() => {
    if (!statusMsg) return;
    const timer = setTimeout(() => setStatusMsg(null), 4000);
    return () => clearTimeout(timer);
  }, [statusMsg]);

  useEffect(() => {
    setName(user.name ?? '');
    setCompanyName(user.companyName ?? '');
  }, [user.name, user.companyName]);

  useEffect(() => {
    setOrgNameInput(activeMembership?.organisationName ?? '');
  }, [activeMembership?.organisationName]);

  const sessionsQuery = useQuery({
    queryKey: ['user-sessions'],
    queryFn: () => apiRequest<UserSessionItem[]>('/users/me/sessions'),
  });

  const canManageTeam =
    activeMembership?.role === 'OWNER' || activeMembership?.role === 'ADMIN';

  const membersQuery = useQuery({
    queryKey: ['org-members', activeOrgId],
    queryFn: () =>
      apiRequest<OrgMemberItem[]>(`/organisations/${activeOrgId}/members`),
  });

  const invitationsQuery = useQuery({
    queryKey: ['org-invitations', activeOrgId],
    enabled: canManageTeam,
    queryFn: () =>
      apiRequest<PendingInviteItem[]>(
        `/organisations/${activeOrgId}/invitations`,
      ),
  });

  const saveProfile = useMutation({
    mutationFn: () =>
      apiRequest('/users/me', {
        method: 'PATCH',
        body: {
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(companyName.trim() ? { companyName: companyName.trim() } : {}),
        },
      }),
    onSuccess: () => {
      setErrMsg(null);
      setStatusMsg('Profile updated.');
      void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
    onError: (e: unknown) => {
      setStatusMsg(null);
      setErrMsg(e instanceof Error ? e.message : 'Failed to save profile.');
    },
  });

  const revokeSession = useMutation({
    mutationFn: (sessionId: string) =>
      apiRequest(`/users/me/sessions/${sessionId}`, { method: 'DELETE' }),
    onSuccess: () => {
      setErrMsg(null);
      setStatusMsg('Session revoked.');
      void queryClient.invalidateQueries({ queryKey: ['user-sessions'] });
    },
    onError: (e: unknown) => {
      setStatusMsg(null);
      setErrMsg(e instanceof Error ? e.message : 'Failed to revoke session.');
    },
  });

  const createOrg = useMutation({
    mutationFn: () =>
      apiRequest('/organisations', {
        method: 'POST',
        body: { name: newOrgName.trim() },
      }),
    onSuccess: () => {
      setErrMsg(null);
      setStatusMsg('Organisation created.');
      setNewOrgName('');
      void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
    onError: (e: unknown) => {
      setStatusMsg(null);
      setErrMsg(e instanceof Error ? e.message : 'Failed to create org.');
    },
  });

  const inviteMember = useMutation({
    mutationFn: () =>
      apiRequest<PendingInviteItem>(`/organisations/${activeOrgId}/invitations`, {
        method: 'POST',
        body: { email: inviteEmail.trim(), role: inviteRole },
      }),
    onSuccess: (created) => {
      setErrMsg(null);
      setStatusMsg('Invitation created and queued.');
      setInviteEmail('');
      setPendingInvites((prev) => [created, ...prev]);
      void queryClient.invalidateQueries({
        queryKey: ['org-invitations', activeOrgId],
      });
    },
    onError: (e: unknown) => {
      setStatusMsg(null);
      setErrMsg(e instanceof Error ? e.message : 'Invitation failed.');
    },
  });

  const revokeInvite = useMutation({
    mutationFn: (invitationId: string) =>
      apiRequest(
        `/organisations/${activeOrgId}/invitations/${invitationId}/revoke`,
        { method: 'POST' },
      ),
    onSuccess: (_, invitationId) => {
      setErrMsg(null);
      setStatusMsg('Invitation revoked.');
      setPendingInvites((prev) => prev.filter((inv) => inv.id !== invitationId));
      void queryClient.invalidateQueries({
        queryKey: ['org-invitations', activeOrgId],
      });
    },
    onError: (e: unknown) => {
      setStatusMsg(null);
      setErrMsg(e instanceof Error ? e.message : 'Failed to revoke invitation.');
    },
  });

  const renameOrg = useMutation({
    mutationFn: () =>
      apiRequest(`/organisations/${activeOrgId}`, {
        method: 'PATCH',
        body: { name: orgNameInput.trim() },
      }),
    onSuccess: () => {
      setErrMsg(null);
      setStatusMsg('Organisation renamed.');
      void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
    onError: (e: unknown) => {
      setStatusMsg(null);
      setErrMsg(
        e instanceof Error ? e.message : 'Failed to rename organisation.',
      );
    },
  });

  const updateMemberRole = useMutation({
    mutationFn: ({
      memberId,
      role,
    }: {
      memberId: string;
      role: OrgRole;
    }) =>
      apiRequest(`/organisations/${activeOrgId}/members/${memberId}`, {
        method: 'PATCH',
        body: { role },
      }),
    onSuccess: () => {
      setErrMsg(null);
      setStatusMsg('Member role updated.');
      void queryClient.invalidateQueries({ queryKey: ['org-members', activeOrgId] });
      void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
    onError: (e: unknown) => {
      setStatusMsg(null);
      setErrMsg(e instanceof Error ? e.message : 'Failed to update role.');
    },
  });

  const removeMember = useMutation({
    mutationFn: (memberId: string) =>
      apiRequest(`/organisations/${activeOrgId}/members/${memberId}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      setErrMsg(null);
      setStatusMsg('Member removed from organisation.');
      void queryClient.invalidateQueries({ queryKey: ['org-members', activeOrgId] });
    },
    onError: (e: unknown) => {
      setStatusMsg(null);
      setErrMsg(e instanceof Error ? e.message : 'Failed to remove member.');
    },
  });

  const sessions = sessionsQuery.data ?? [];
  const members = membersQuery.data ?? [];
  const currentRole =
    user.memberships?.find((m) => m.organisationId === activeOrgId)?.role ??
    'VIEWER';

  let sessionsBody: React.ReactNode;
  if (sessionsQuery.isLoading) {
    sessionsBody = (
      <p className="text-[13px] text-on-surface-muted">
        Loading active sessions...
      </p>
    );
  } else if (sessions.length === 0) {
    sessionsBody = (
      <p className="text-[13px] text-on-surface-muted">
        No active sessions found.
      </p>
    );
  } else {
    sessionsBody = sessions.map((s) => (
      <div
        key={s.id}
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-subtle px-4 py-2.5 text-[13px]"
      >
        <div>
          <p className="font-medium text-on-surface">
            {s.userAgent || 'Browser Session'}{' '}
            {s.isCurrent && (
              <span className="ml-1 rounded bg-primary-container px-2 py-0.5 text-[11px] font-semibold text-on-primary-container">
                Current
              </span>
            )}
          </p>
          <p className="text-[11px] text-on-surface-muted">
            Created {new Date(s.createdAt).toLocaleString()}
          </p>
        </div>
        {!s.isCurrent && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => revokeSession.mutate(s.id)}
          >
            Revoke
          </Button>
        )}
      </div>
    ));
  }

  let membersBody: React.ReactNode;
  if (membersQuery.isLoading) {
    membersBody = (
      <p className="text-[13px] text-on-surface-muted">
        Loading organisation members...
      </p>
    );
  } else if (members.length === 0) {
    membersBody = (
      <p className="text-[13px] text-on-surface-muted">No members found.</p>
    );
  } else {
    membersBody = members.map((m) => (
      <div
        key={m.id}
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-subtle px-4 py-2.5 text-[13px]"
      >
        <div>
          <p className="font-medium text-on-surface">
            {m.name || m.email}
            {m.userId === user.id && (
              <span className="ml-1.5 rounded bg-primary-container px-2 py-0.5 text-[11px] font-semibold text-on-primary-container">
                You
              </span>
            )}
          </p>
          <p className="text-[12px] text-on-surface-muted">{m.email}</p>
        </div>
        <div className="flex items-center gap-2">
          {currentRole === 'OWNER' && m.userId !== user.id ? (
            <select
              aria-label={`Role for ${m.email}`}
              value={m.role}
              disabled={updateMemberRole.isPending}
              onChange={(e) =>
                updateMemberRole.mutate({
                  memberId: m.id,
                  role: e.target.value as OrgRole,
                })
              }
              className="rounded border border-outline bg-surface px-2.5 py-1 font-mono text-[12px] font-semibold text-on-surface"
            >
              <option value="OWNER">OWNER</option>
              <option value="ADMIN">ADMIN</option>
              <option value="MEMBER">MEMBER</option>
              <option value="VIEWER">VIEWER</option>
            </select>
          ) : (
            <span className="rounded bg-surface-muted px-2.5 py-1 font-mono text-[12px] font-semibold text-on-surface">
              {m.role}
            </span>
          )}

          {(currentRole === 'OWNER' || currentRole === 'ADMIN') &&
            m.userId !== user.id && (
              <Button
                size="sm"
                variant="secondary"
                disabled={removeMember.isPending}
                onClick={() => {
                  if (
                    window.confirm(
                      `Remove ${m.email} from this organisation?`,
                    )
                  ) {
                    removeMember.mutate(m.id);
                  }
                }}
              >
                Remove
              </Button>
            )}
        </div>
      </div>
    ));
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] font-bold text-on-surface">
          Organisation &amp; Account Settings
        </h1>
        <p className="mt-1 text-[14px] text-on-surface-subtle">
          Manage your profile, active sessions, and organisation team members.
        </p>
      </div>

      {(errMsg ||
        sessionsQuery.error ||
        membersQuery.error ||
        invitationsQuery.error) && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
        >
          {errMsg ??
            ((sessionsQuery.error ?? membersQuery.error ?? invitationsQuery.error) instanceof
            Error
              ? (sessionsQuery.error ?? membersQuery.error ?? invitationsQuery.error)
                  ?.message
              : 'Unable to load settings data.')}
        </div>
      )}
      {statusMsg && (
        <div className="rounded-lg border border-pass/30 bg-pass-container p-3 text-[13px] text-on-pass-container">
          {statusMsg}
        </div>
      )}

      {/* Profile */}
      <Card>
        <h2 className="text-[16px] font-semibold text-on-surface">Profile</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            saveProfile.mutate();
          }}
          className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3"
        >
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Full Name"
            className="rounded-lg border border-outline bg-surface px-3 py-2 text-[13px]"
          />
          <input
            type="text"
            value={companyName}
            onChange={(e) => setCompanyName(e.target.value)}
            placeholder="Store / Company Name"
            className="rounded-lg border border-outline bg-surface px-3 py-2 text-[13px]"
          />
          <Button type="submit" disabled={saveProfile.isPending}>
            {saveProfile.isPending ? 'Saving...' : 'Save Profile'}
          </Button>
        </form>
      </Card>

      {/* Active Sessions */}
      <Card>
        <h2 className="text-[16px] font-semibold text-on-surface">
          Active Sessions
        </h2>
        <div className="mt-3 space-y-2">{sessionsBody}</div>
      </Card>

      {/* Organisation Members & Invitations */}
      <Card>
        <h2 className="text-[16px] font-semibold text-on-surface">
          Organisation Members
        </h2>
        <div className="mt-3 space-y-2">{membersBody}</div>

        {canManageTeam && (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                inviteMember.mutate();
              }}
              className="mt-5 grid grid-cols-1 gap-3 border-t border-outline-subtle pt-4 sm:grid-cols-3"
            >
              <input
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="teammate@mystore.com"
                className="rounded-lg border border-outline bg-surface px-3 py-2 text-[13px]"
              />
              <select
                aria-label="Invitation role"
                value={inviteRole}
                onChange={(e) =>
                  setInviteRole(e.target.value as 'ADMIN' | 'MEMBER' | 'VIEWER')
                }
                className="rounded-lg border border-outline bg-surface px-3 py-2 text-[13px]"
              >
                <option value="ADMIN">ADMIN</option>
                <option value="MEMBER">MEMBER</option>
                <option value="VIEWER">VIEWER</option>
              </select>
              <Button type="submit" disabled={inviteMember.isPending}>
                {inviteMember.isPending ? 'Inviting...' : 'Invite Member'}
              </Button>
            </form>

            {((invitationsQuery.data ?? pendingInvites).length > 0) && (
              <div className="mt-4 space-y-2 border-t border-outline-subtle pt-4">
                <p className="text-[12px] font-semibold uppercase text-on-surface-muted">
                  Pending Invitations
                </p>
                {(invitationsQuery.data ?? pendingInvites).map((inv) => (
                  <div
                    key={inv.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-outline-subtle px-3 py-2 text-[13px]"
                  >
                    <div>
                      <span className="font-medium text-on-surface">
                        {inv.email}
                      </span>
                      <span className="ml-2 font-mono text-[11px] text-on-surface-muted">
                        {inv.role}
                      </span>
                      {inv.expiresAt && (
                        <span className="ml-2 text-[11px] text-on-surface-muted">
                          · Expires {new Date(inv.expiresAt).toLocaleDateString()}
                        </span>
                      )}
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={revokeInvite.isPending}
                      onClick={() => revokeInvite.mutate(inv.id)}
                    >
                      Revoke
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </Card>

      {/* Rename Active Organisation */}
      {(currentRole === 'OWNER' || currentRole === 'ADMIN') && (
        <Card>
          <h2 className="text-[16px] font-semibold text-on-surface">
            Rename Active Organisation
          </h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              renameOrg.mutate();
            }}
            className="mt-4 flex flex-col gap-3 sm:flex-row"
          >
            <input
              type="text"
              required
              value={orgNameInput}
              onChange={(e) => setOrgNameInput(e.target.value)}
              placeholder="Organisation Name"
              className="flex-1 rounded-lg border border-outline bg-surface px-3 py-2 text-[13px]"
            />
            <Button type="submit" disabled={renameOrg.isPending}>
              {renameOrg.isPending ? 'Saving...' : 'Rename Organisation'}
            </Button>
          </form>
        </Card>
      )}

      {/* Create New Organisation */}
      <Card>
        <h2 className="text-[16px] font-semibold text-on-surface">
          Create Additional Organisation
        </h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createOrg.mutate();
          }}
          className="mt-4 flex flex-col gap-3 sm:flex-row"
        >
          <input
            type="text"
            required
            value={newOrgName}
            onChange={(e) => setNewOrgName(e.target.value)}
            placeholder="New Storefront Organisation"
            className="flex-1 rounded-lg border border-outline bg-surface px-3 py-2 text-[13px]"
          />
          <Button type="submit" disabled={createOrg.isPending}>
            {createOrg.isPending ? 'Creating...' : 'Create Organisation'}
          </Button>
        </form>
      </Card>

      {/* Danger Zone — Delete Account */}
      <Card className="border-error/30 bg-error-container/20">
        <h2 className="text-[16px] font-semibold text-on-error-container">
          Danger Zone — Delete Account
        </h2>
        <p className="mt-1 text-[13px] text-on-surface-subtle">
          Soft-delete your user account, clear your personal profile, and
          immediately sign out of all active sessions.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (deleteConfirm === 'DELETE') {
              setErrMsg(null);
              deleteAccount.mutate();
            }
          }}
          className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center"
        >
          <input
            type="text"
            aria-label="Type DELETE to confirm account deletion"
            value={deleteConfirm}
            onChange={(e) => setDeleteConfirm(e.target.value)}
            placeholder="Type DELETE to confirm"
            className="flex-1 rounded-lg border border-outline bg-surface px-3 py-2 font-mono text-[13px] text-on-surface"
          />
          <Button
            type="submit"
            variant="secondary"
            disabled={deleteConfirm !== 'DELETE' || deleteAccount.isPending}
            className="border-error bg-error text-on-error hover:bg-error/90"
          >
            {deleteAccount.isPending ? 'Deleting...' : 'Delete Account'}
          </Button>
        </form>
      </Card>
    </div>
  );
}

export default function SettingsPage() {
  return (
    <DashboardShell>
      {({ user, activeOrgId }) => (
        <SettingsContent user={user} activeOrgId={activeOrgId} />
      )}
    </DashboardShell>
  );
}
