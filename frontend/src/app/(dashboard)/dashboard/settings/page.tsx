'use client';

import Link from 'next/link';
import { describeUserAgent } from '@/lib/utils/user-agent';
import { WorkspaceSettingsLayout } from '@/features/workspaces/components/workspace-settings-layout';
import { PageHeader } from '@/components/ui/page-header';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useCurrentUser } from '@/features/auth/current-user';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input } from '@/components/ui/field';
import { SkeletonRows } from '@/components/ui/skeleton';
import { AuthUser } from '@/features/auth/use-auth';
import { NotificationPreferencesCard } from '@/features/notifications/components/notification-preferences-card';
import { apiRequest } from '@/lib/api/client';
import {
  clearAllScanTokens,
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

interface UserProfileResponse {
  id: string;
  email: string;
  name: string | null;
  companyName: string | null;
  marketingOptIn: boolean;
}

function SettingsContent({ user }: Readonly<{ user: AuthUser }>) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [name, setName] = useState(user.name ?? '');
  const [companyName, setCompanyName] = useState(user.companyName ?? '');
  const [marketingOptIn, setMarketingOptIn] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const profileQuery = useQuery({
    queryKey: ['user-profile', user.id],
    queryFn: () => apiRequest<UserProfileResponse>('/users/me'),
  });

  const deactivateAccount = useMutation({
    mutationFn: () =>
      apiRequest<{ deleted: true }>('/auth/me', {
        method: 'DELETE',
        body: { confirm: true },
        skipAuthRefresh: true,
      }),
    onSuccess: async () => {
      await queryClient.cancelQueries();
      clearPendingClaimScan();
      clearPendingInvite();
      clearAllScanTokens();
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
    setName(profileQuery.data?.name ?? user.name ?? '');
    setCompanyName(profileQuery.data?.companyName ?? user.companyName ?? '');
    if (profileQuery.data) {
      setMarketingOptIn(profileQuery.data.marketingOptIn);
    }
  }, [
    profileQuery.data,
    user.name,
    user.companyName,
  ]);

  const sessionsQuery = useQuery({
    queryKey: ['user-sessions'],
    queryFn: () => apiRequest<UserSessionItem[]>('/users/me/sessions'),
  });

  const saveProfile = useMutation({
    mutationFn: () =>
      apiRequest('/users/me', {
        method: 'PATCH',
        body: {
          name: name.trim(),
          companyName: companyName.trim(),
          marketingOptIn,
        },
      }),
    onSuccess: () => {
      setErrMsg(null);
      setStatusMsg('Profile updated.');
      void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
      void queryClient.invalidateQueries({ queryKey: ['user-profile', user.id] });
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

  const revokeOtherSessions = useMutation({
    mutationFn: () =>
      apiRequest<{ revokedCount: number }>('/users/me/sessions', {
        method: 'DELETE',
      }),
    onSuccess: (res) => {
      setErrMsg(null);
      setStatusMsg(
        res.revokedCount > 0
          ? `Revoked ${res.revokedCount} other session(s).`
          : 'No other active sessions to revoke.',
      );
      void queryClient.invalidateQueries({ queryKey: ['user-sessions'] });
    },
    onError: (e: unknown) => {
      setStatusMsg(null);
      setErrMsg(
        e instanceof Error ? e.message : 'Failed to revoke other sessions.',
      );
    },
  });

  const sessions = sessionsQuery.data ?? [];

  let sessionsBody: React.ReactNode;
  if (sessionsQuery.isLoading) {
    sessionsBody = <SkeletonRows rows={2} label="Loading active sessions" />;
  } else if (sessions.length === 0) {
    sessionsBody = <EmptyState title="No active sessions found." className="py-4" />;
  } else {
    sessionsBody = sessions.map((s) => (
      <div
        key={s.id}
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-subtle px-4 py-2.5 text-body-sm"
      >
        <div>
          <p className="font-medium text-on-surface">
            {describeUserAgent(s.userAgent)}{' '}
            {s.isCurrent && (
              <span className="ml-1 rounded bg-primary-container px-2 py-0.5 text-caption font-semibold text-on-primary-container">
                Current
              </span>
            )}
          </p>
          <p className="text-caption text-on-surface-muted">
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

  return (
    <div className="space-y-6">
      <PageHeader
        title="Settings"
        description="Manage your profile and active sessions."
      />
      <p className="text-body-sm text-on-surface-muted">
        Looking after email for other businesses?{' '}
        <Link href="/dashboard/clients" className="font-semibold text-primary hover:underline">
          Set up client workspaces
        </Link>
        .
      </p>

      {(errMsg || sessionsQuery.error) && (
        <Alert variant="error">
          {errMsg ??
            (sessionsQuery.error instanceof Error
              ? sessionsQuery.error.message
              : 'Unable to load settings data.')}
        </Alert>
      )}
      {statusMsg && (
        <Alert variant="success">{statusMsg}</Alert>
      )}

      {/* Profile */}
      <Card>
        <h2 className="text-h3 font-semibold text-on-surface">Profile</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            saveProfile.mutate();
          }}
          className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3 sm:items-end"
        >
          <Field label="Full Name">
            <Input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Full Name"
            />
          </Field>
          <Field label="Store / Company Name">
            <Input
              type="text"
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              placeholder="Store / Company Name"
            />
          </Field>
          <Button type="submit" disabled={saveProfile.isPending}>
            {saveProfile.isPending ? 'Saving...' : 'Save Profile'}
          </Button>
          <label className="sm:col-span-3 flex items-center gap-2 text-body-sm text-on-surface-subtle">
            <input
              type="checkbox"
              checked={marketingOptIn}
              onChange={(e) => setMarketingOptIn(e.target.checked)}
              className="h-4 w-4 rounded border-outline accent-primary"
            />
            <span>Receive product updates and email deliverability tips</span>
          </label>
        </form>
      </Card>

      {/* Active Sessions */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-h3 font-semibold text-on-surface">
            Active Sessions
          </h2>
          {sessions.some((s) => !s.isCurrent) && (
            <Button
              size="sm"
              variant="secondary"
              disabled={revokeOtherSessions.isPending}
              onClick={() => revokeOtherSessions.mutate()}
            >
              {revokeOtherSessions.isPending
                ? 'Revoking...'
                : 'Revoke all other sessions'}
            </Button>
          )}
        </div>
        <div className="mt-3 space-y-2">{sessionsBody}</div>
      </Card>

      <NotificationPreferencesCard userId={user.id} />

      {/* Delete Account */}
      <Card className="border-error/30">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-h3 font-semibold text-on-surface">
              Delete Account
            </h2>
            <p className="mt-1 text-body-sm text-on-surface-subtle">
              Permanently delete your account and personal data. This cannot be
              undone.
            </p>
          </div>
          <Button
            type="button"
            variant="danger"
            onClick={() => {
              setDeleteConfirmText('');
              setConfirmingDelete(true);
            }}
            disabled={deactivateAccount.isPending}
          >
            {deactivateAccount.isPending ? 'Deleting...' : 'Delete account'}
          </Button>
        </div>
        <ConfirmDialog
          open={confirmingDelete}
          title="Delete your account?"
          description="This action is permanent and cannot be undone. Deleting your account will:"
          confirmLabel="Delete account"
          variant="danger"
          isPending={deactivateAccount.isPending}
          confirmDisabled={deleteConfirmText.trim() !== 'DELETE'}
          onCancel={() => {
            setConfirmingDelete(false);
            setDeleteConfirmText('');
          }}
          onConfirm={() => {
            setErrMsg(null);
            setConfirmingDelete(false);
            setDeleteConfirmText('');
            deactivateAccount.mutate();
          }}
        >
          <ul className="mt-3 list-disc space-y-1.5 pl-4 text-body-sm text-on-surface-subtle">
            <li>Sign you out of all active sessions immediately</li>
            <li>
              Remove your profile, linked Google identity, and solo-owned
              domains
            </li>
            <li>
              Keep shared workspaces intact (transfer ownership first if you are
              the sole owner)
            </li>
          </ul>
          <div className="mt-4">
            <Field label="Type DELETE to confirm">
              <Input
                type="text"
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder="DELETE"
                autoComplete="off"
              />
            </Field>
          </div>
        </ConfirmDialog>
      </Card>
    </div>
  );
}

export default function SettingsPage() {
  const user = useCurrentUser();
  return (
    <WorkspaceSettingsLayout>
      <SettingsContent user={user} />
    </WorkspaceSettingsLayout>
  );
}
