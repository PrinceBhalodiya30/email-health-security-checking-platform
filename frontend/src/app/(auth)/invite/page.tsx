'use client';

import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button, getButtonClassName } from '@/components/ui/button';
import { useAuthSession } from '@/features/auth/use-auth';
import { apiRequest } from '@/lib/api/client';
import { savePendingInvite } from '@/lib/auth/scan-token-store';

export default function InvitePage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get('token');
  const auth = useAuthSession();
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    if (!auth.isLoading && !auth.data) {
      savePendingInvite(token);
      router.replace('/login');
    }
  }, [auth.data, auth.isLoading, router, token]);

  const acceptMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ workspaceId: string; workspaceName: string; role: string }>(
        '/workspaces/invitations/accept',
        { method: 'POST', body: { token } },
      ),
    onSuccess: (result) => {
      setMessage(`Joined ${result.workspaceName} as ${result.role}.`);
    },
  });

  if (!token) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md items-center px-4">
        <Card className="w-full text-center">
          <h1 className="text-[20px] font-bold text-on-surface">Invitation missing</h1>
          <p className="mt-2 text-[14px] text-on-surface-subtle">Open the complete invitation link from your email.</p>
        </Card>
      </main>
    );
  }

  if (auth.isLoading) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md items-center px-4">
        <Card className="w-full text-center">
          <p className="text-[13px] text-on-surface-muted">Checking invitation...</p>
        </Card>
      </main>
    );
  }

  if (!auth.data) {
    return null;
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md items-center px-4">
      <Card className="w-full">
        <h1 className="text-[20px] font-bold text-on-surface">Workspace invitation</h1>
        <p className="mt-2 text-[14px] text-on-surface-subtle">
          Accept this invitation while signed in as {auth.data.email}.
        </p>
        {message ? (
          <div className="mt-5 space-y-4">
            <p role="status" className="text-[14px] font-medium text-pass">{message}</p>
            <Link href="/dashboard/clients" className={getButtonClassName('primary', 'md')}>View clients</Link>
          </div>
        ) : (
          <Button
            className="mt-5 w-full"
            disabled={acceptMutation.isPending}
            onClick={() => acceptMutation.mutate()}
          >
            {acceptMutation.isPending ? 'Accepting...' : 'Accept invitation'}
          </Button>
        )}
        {acceptMutation.isError && (
          <p role="alert" className="mt-3 text-[13px] text-error">
            {acceptMutation.error instanceof Error
              ? acceptMutation.error.message
              : 'Could not accept invitation.'}
          </p>
        )}
      </Card>
    </main>
  );
}
