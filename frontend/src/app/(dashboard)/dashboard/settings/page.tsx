'use client';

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
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input } from '@/components/ui/field';
import { SkeletonRows } from '@/components/ui/skeleton';
import { AuthUser } from '@/features/auth/use-auth';
import { NotificationPreferencesCard } from '@/features/notifications/components/notification-preferences-card';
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
  const [deactivateConfirm, setDeactivateConfirm] = useState('');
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
        title="Account Settings"
        description="Manage your profile and active sessions."
      />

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

      {/* Danger Zone — Delete Account */}
      <Card className="border-error/30 bg-error-container/20">
        <h2 className="text-h3 font-semibold text-on-error-container">
          Danger Zone — Delete Account
        </h2>
        <p className="mt-1 text-body-sm text-on-surface-subtle">
          This signs you out everywhere and permanently deletes your account:
          your name, company and linked Google identity are removed, your email
          is anonymised, and the domains and monitoring only you had access to
          are removed. Workspaces other people still use are kept; if you are
          their only owner, transfer ownership first. This cannot be undone.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (deactivateConfirm === 'DELETE') {
              setErrMsg(null);
              deactivateAccount.mutate();
            }
          }}
          className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center"
        >
          <Input
            type="text"
            aria-label="Type DELETE to confirm account deletion"
            value={deactivateConfirm}
            onChange={(e) => setDeactivateConfirm(e.target.value)}
            placeholder="Type DELETE to confirm"
            className="flex-1 font-mono"
          />
          <Button
            type="submit"
            variant="secondary"
            disabled={
              deactivateConfirm !== 'DELETE' || deactivateAccount.isPending
            }
            className="border-error bg-error text-on-error hover:bg-error/90"
          >
            {deactivateAccount.isPending
              ? 'Deleting...'
              : 'Delete Account'}
          </Button>
        </form>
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
