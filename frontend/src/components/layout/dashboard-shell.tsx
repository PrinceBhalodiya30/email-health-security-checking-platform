'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Lock, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ReactNode, useEffect, useRef, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { getButtonClassName } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton, SkeletonCard } from '@/components/ui/skeleton';
import { CurrentUserContext } from '@/features/auth/current-user';
import { useAuthSession } from '@/features/auth/use-auth';
import { apiRequest } from '@/lib/api/client';
import {
  clearPendingClaimScan,
  getPendingClaimScan,
  getPendingInvite,
  clearPendingInvite,
  getScanToken,
  removeScanToken,
} from '@/lib/auth/scan-token-store';
import { switchToPersonalIfReadOnly } from '@/features/workspaces/ensure-operable-workspace';
import { ViewerWorkspaceNotice } from '@/features/workspaces/components/viewer-workspace-notice';
import { WorkspaceSwitcher } from '@/features/workspaces/components/workspace-switcher';
import { UserMenu } from './user-menu';
import { buildLoginHref } from '@/lib/auth/safe-next';
import { DashboardSidebar } from './dashboard-sidebar';

export function DashboardShell({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { data: user, isLoading, isFetching, isError } = useAuthSession();
  const processedPostAuthRef = useRef(false);
  const [postAuthNotice, setPostAuthNotice] = useState<string | null>(null);
  const [postAuthError, setPostAuthError] = useState<string | null>(null);

  useEffect(() => {
    if (!postAuthNotice) return;
    const timer = setTimeout(() => setPostAuthNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [postAuthNotice]);

  useEffect(() => {
    setPostAuthNotice(null);
    setPostAuthError(null);
  }, [pathname]);

  useEffect(() => {
    if (!user || processedPostAuthRef.current) {
      return;
    }

    const pendingClaimScanId = getPendingClaimScan();
    const pendingInviteToken = getPendingInvite();
    if (!pendingClaimScanId && !pendingInviteToken) return;
    processedPostAuthRef.current = true;

    if (pendingInviteToken) {
      clearPendingInvite();
      void apiRequest<{
        workspaceName: string;
        role: string;
        alreadyMember?: boolean;
      }>('/workspaces/invitations/accept', {
        method: 'POST',
        body: { token: pendingInviteToken },
      })
        .then((result) => {
          setPostAuthNotice(
            result.alreadyMember
              ? `You are already a member of ${result.workspaceName}.`
              : `Joined ${result.workspaceName} as ${result.role}.`,
          );
          void queryClient.invalidateQueries();
          router.replace('/dashboard');
        })
        .catch((error) => {
          setPostAuthError(
            error instanceof Error
              ? error.message
              : 'Unable to accept the workspace invitation.',
          );
        });
      return;
    }

    const runPostAuth = async () => {
      if (pendingClaimScanId) {
        clearPendingClaimScan();
        const capabilityToken = getScanToken(pendingClaimScanId);
        if (!capabilityToken) {
          setPostAuthError(
            'Could not auto-claim scan because the browser access token was missing or expired.',
          );
          return;
        }
        try {
          // A read-only (VIEWER) workspace cannot claim scans; use the user's own.
          if (await switchToPersonalIfReadOnly().catch(() => false)) {
            await queryClient.invalidateQueries();
          }
          await apiRequest<{ scanId: string; alreadyClaimed: boolean }>(
            `/scans/${encodeURIComponent(pendingClaimScanId)}/claim`,
            {
              method: 'POST',
              body: {
                capabilityToken,
              },
            },
          );
          removeScanToken(pendingClaimScanId);
          await queryClient.invalidateQueries({ queryKey: ['scans'] });
          router.replace(`/dashboard/scans/${pendingClaimScanId}`);
        } catch (err: unknown) {
          setPostAuthError(
            err instanceof Error
              ? err.message
              : 'Unable to claim your scan automatically.',
          );
        }
      }
    };

    void runPostAuth();
  }, [user, queryClient, router]);

  const isAuthenticated = Boolean(!isLoading && !isError && user);

  const loginHref = buildLoginHref(pathname);

  useEffect(() => {
    if (!isLoading && !isFetching && (isError || !user)) {
      queryClient.removeQueries({ queryKey: ['auth', 'me'] });
      router.replace(loginHref);
    }
  }, [isLoading, isFetching, isError, user, queryClient, router, loginHref]);

  let mainContent: ReactNode;
  if (isLoading) {
    mainContent = (
      <div role="status" className="space-y-4 py-4">
        <span className="sr-only">Loading your workspace…</span>
        <Skeleton className="h-9 w-1/3" />
        <div className="grid gap-4 sm:grid-cols-3">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
      </div>
    );
  } else if (isError || !user) {
    mainContent = (
      <Card className="mx-auto max-w-md text-center">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-primary-container text-primary">
          <Lock className="h-6 w-6" aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-h2 font-bold text-on-surface">
          Sign in to access your workspace
        </h1>
        <p className="mt-2 text-body text-on-surface-subtle">
          Your claimed scans and managed domains are kept private to your
          workspace.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href={loginHref} className={getButtonClassName('primary', 'md')}>
            Sign In
          </Link>
          <Link href="/" className={getButtonClassName('secondary', 'md')}>
            Public Scanner
          </Link>
        </div>
      </Card>
    );
  } else {
    mainContent = (
      <CurrentUserContext.Provider value={user}>
        {children}
      </CurrentUserContext.Provider>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-surface-subtle lg:flex-row">
      <a href="#main-content" className="skip-link">Skip to main content</a>
      {isAuthenticated && (
        <DashboardSidebar
          mobileActions={
            <>
              <WorkspaceSwitcher />
              <UserMenu showAdminLink />
            </>
          }
        />
      )}

      <main id="main-content" tabIndex={-1} className="min-w-0 flex-1 outline-none">
        {isAuthenticated && (
          <header className="sticky top-0 z-20 hidden h-16 items-center justify-between gap-3 border-b border-outline-subtle bg-surface px-4 sm:px-8 lg:flex">
            <WorkspaceSwitcher />
            <UserMenu showAdminLink />
          </header>
        )}
        <div
          className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-8 sm:py-8"
        >
          {/* Domains and scans show a page-specific version of this notice. */}
          {isAuthenticated &&
            pathname !== '/dashboard/domains' &&
            pathname !== '/dashboard/scans' && <ViewerWorkspaceNotice />}
          {postAuthError && (
            <Alert
              variant="error"
              action={
                <button
                  type="button"
                  aria-label="Dismiss error"
                  onClick={() => setPostAuthError(null)}
                  className="rounded p-1 hover:bg-error/10"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              }
            >
              {postAuthError}
            </Alert>
          )}
          {postAuthNotice && (
            <Alert
              variant="success"
              action={
                <button
                  type="button"
                  aria-label="Dismiss notice"
                  onClick={() => setPostAuthNotice(null)}
                  className="rounded p-1 hover:bg-pass/10"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              }
            >
              {postAuthNotice}
            </Alert>
          )}

          {mainContent}
        </div>
      </main>
    </div>
  );
}
