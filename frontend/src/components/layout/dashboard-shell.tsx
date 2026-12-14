'use client';

import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Lock, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ReactNode, useEffect, useRef, useState } from 'react';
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
import { WorkspaceSwitcher } from '@/features/workspaces/components/workspace-switcher';
import { UserMenu } from './user-menu';
import { DashboardSidebar } from './dashboard-sidebar';

/** Data-heavy pages (wide tables, reports) get max-w-7xl; forms and overview stay at max-w-6xl. */
const WIDE_ROUTE_PREFIXES = [
  '/dashboard/domains',
  '/dashboard/scans',
  '/dashboard/notifications',
  '/dashboard/fix-wizard',
];

export function isWideDataPage(pathname: string | null): boolean {
  return Boolean(pathname && WIDE_ROUTE_PREFIXES.some((prefix) => pathname.startsWith(prefix)));
}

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

  useEffect(() => {
    if (!isLoading && !isFetching && (isError || !user)) {
      queryClient.removeQueries({ queryKey: ['auth', 'me'] });
      router.replace('/login');
    }
  }, [isLoading, isFetching, isError, user, queryClient, router]);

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
          Your claimed scans, managed domains, and monitoring alerts are
          protected.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/login" className={getButtonClassName('primary', 'md')}>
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
    <div className="flex min-h-screen flex-col bg-surface-subtle lg:h-screen lg:flex-row lg:overflow-hidden">
      <a href="#main-content" className="skip-link">Skip to main content</a>
      {isAuthenticated && <DashboardSidebar />}

      <main id="main-content" tabIndex={-1} className="flex-1 outline-none lg:h-full lg:overflow-y-auto">
        {isAuthenticated && (
          <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-outline bg-surface px-4 py-2.5 sm:px-8">
            <WorkspaceSwitcher />
            <UserMenu showAdminLink />
          </header>
        )}
        <div
          className={`mx-auto ${isWideDataPage(pathname) ? 'max-w-7xl' : 'max-w-6xl'} space-y-6 px-4 py-6 sm:px-8 sm:py-8`}
        >
          {postAuthError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-lg border border-error/30 bg-error-container p-3 text-body-sm font-medium text-on-error-container"
            >
              <span>{postAuthError}</span>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setPostAuthError(null)}
                className="rounded p-1 hover:bg-error/10"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}
          {postAuthNotice && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-pass/30 bg-pass-container p-3 text-body-sm font-medium text-on-pass-container">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{postAuthNotice}</span>
              </div>
              <button
                type="button"
                aria-label="Dismiss notice"
                onClick={() => setPostAuthNotice(null)}
                className="rounded p-1 hover:bg-pass/10"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}

          {mainContent}
        </div>
      </main>
    </div>
  );
}
