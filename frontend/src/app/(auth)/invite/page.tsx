'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { SkeletonRows } from '@/components/ui/skeleton';
import { Button, getButtonClassName } from '@/components/ui/button';
import { useAuthSession } from '@/features/auth/use-auth';
import { apiRequest } from '@/lib/api/client';
import { savePendingInvite } from '@/lib/auth/scan-token-store';

function InviteContent() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const token = searchParams.get('token');
  const auth = useAuthSession();
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    if (!auth.isLoading && (auth.isError || !auth.data)) {
      savePendingInvite(token);
      router.replace('/login');
    }
  }, [auth.data, auth.isError, auth.isLoading, router, token]);

  const acceptMutation = useMutation({
    mutationFn: () =>
      apiRequest<{
        workspaceId: string;
        workspaceName: string;
        role: string;
        alreadyMember?: boolean;
      }>('/workspaces/invitations/accept', { method: 'POST', body: { token } }),
    onSuccess: (result) => {
      setMessage(
        result.alreadyMember
          ? `You are already a member of ${result.workspaceName}.`
          : `Joined ${result.workspaceName} as ${result.role}.`,
      );
    },
  });

  const switchAccountMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ loggedOut: true }>('/auth/logout', {
        method: 'POST',
        skipAuthRefresh: true,
      }).catch(() => ({ loggedOut: true as const })),
    onSettled: async () => {
      await queryClient.cancelQueries();
      queryClient.clear();
      if (token) {
        savePendingInvite(token);
      }
      router.replace('/login');
    },
  });

  if (!token) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md items-center px-4">
        <Card className="w-full text-center">
          <h1 className="text-h2 font-bold text-on-surface">Invitation missing</h1>
          <p className="mt-2 text-body text-on-surface-subtle">Open the complete invitation link from your email.</p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <Link href="/login" className={getButtonClassName('primary', 'sm')}>
              Sign in
            </Link>
            <Link href="/" className={getButtonClassName('secondary', 'sm')}>
              Back to home
            </Link>
          </div>
        </Card>
      </main>
    );
  }

  if (auth.isLoading) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md items-center px-4">
        <Card className="w-full text-center">
          <SkeletonRows rows={1} label="Checking invitation" />
        </Card>
      </main>
    );
  }

  if (auth.isError || !auth.data) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md items-center px-4">
        <Card className="w-full text-center">
          <SkeletonRows rows={1} label="Redirecting to sign in" />
        </Card>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md items-center px-4">
      <Card className="w-full">
        <h1 className="text-h2 font-bold text-on-surface">Workspace invitation</h1>
        <p className="mt-2 text-body text-on-surface-subtle">
          Accept this invitation while signed in as {auth.data.email}.
        </p>
        {message ? (
          <div className="mt-5 space-y-4">
            <output className="block text-body font-medium text-pass">{message}</output>
            <Link href="/dashboard/clients" className={getButtonClassName('primary', 'md')}>View clients</Link>
          </div>
        ) : (
          <div className="mt-5 space-y-2.5">
            <Button
              className="w-full"
              disabled={acceptMutation.isPending || switchAccountMutation.isPending}
              onClick={() => acceptMutation.mutate()}
            >
              {acceptMutation.isPending ? 'Accepting...' : 'Accept invitation'}
            </Button>
            <Button
              variant="secondary"
              className="w-full"
              disabled={acceptMutation.isPending || switchAccountMutation.isPending}
              onClick={() => switchAccountMutation.mutate()}
            >
              {switchAccountMutation.isPending
                ? 'Signing out...'
                : 'Sign in with a different email'}
            </Button>
          </div>
        )}
        {acceptMutation.isError && (
          <Alert variant="error" className="mt-3 text-left">
            {acceptMutation.error instanceof Error
              ? acceptMutation.error.message
              : 'Could not accept invitation.'}
          </Alert>
        )}
      </Card>
    </main>
  );
}

export default function InvitePage() {
  return (
    <Suspense
      fallback={
        <main className="mx-auto flex min-h-screen max-w-md items-center px-4">
          <Card className="w-full text-center">
            <SkeletonRows rows={1} label="Loading invitation" />
          </Card>
        </main>
      }
    >
      <InviteContent />
    </Suspense>
  );
}
