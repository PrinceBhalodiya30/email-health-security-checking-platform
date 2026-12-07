'use client';

import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Loader2, Lock, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ReactNode, useEffect, useRef, useState } from 'react';
import { getButtonClassName } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  AuthUser,
  resolveActiveOrgId,
  useAuthSession,
} from '@/features/auth/use-auth';
import { apiRequest } from '@/lib/api/client';
import {
  clearPendingClaimScan,
  clearPendingInvite,
  getPendingClaimScan,
  getPendingInvite,
  getScanToken,
  removeScanToken,
} from '@/lib/auth/scan-token-store';
import { DashboardSidebar } from './dashboard-sidebar';

export function DashboardShell({
  children,
}: Readonly<{
  children: (ctx: { user: AuthUser; activeOrgId: string }) => ReactNode;
}>) {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { data: user, isLoading, isFetching, isError } = useAuthSession();
  const processedPostAuthRef = useRef(false);
  const [postAuthNotice, setPostAuthNotice] = useState<string | null>(null);
  const [postAuthError, setPostAuthError] = useState<string | null>(null);

  const activeOrgId = resolveActiveOrgId(user);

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
    if (!user || !activeOrgId || processedPostAuthRef.current) {
      return;
    }

    const pendingInvite = getPendingInvite();
    const pendingClaimScanId = getPendingClaimScan();
    if (!pendingInvite && !pendingClaimScanId) {
      return;
    }

    processedPostAuthRef.current = true;

    const runPostAuth = async () => {
      if (pendingInvite) {
        clearPendingInvite();
        try {
          const accepted = await apiRequest<{
            organisationId: string;
            role: string;
          }>('/organisations/invitations/accept', {
            method: 'POST',
            body: { token: pendingInvite },
          });
          await apiRequest(`/organisations/${accepted.organisationId}/switch`, {
            method: 'POST',
          });
          await queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
          await queryClient.invalidateQueries({ queryKey: ['scans'] });
          setPostAuthNotice('Organisation invitation accepted.');
        } catch (err: unknown) {
          setPostAuthError(
            err instanceof Error
              ? err.message
              : 'Unable to accept organisation invitation.',
          );
        }
      }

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
                organisationId: activeOrgId,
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
  }, [user, activeOrgId, queryClient, router]);

  const isAuthenticated = Boolean(
    !isLoading && !isError && user && activeOrgId,
  );

  useEffect(() => {
    if (!isLoading && !isFetching && (isError || !user || !activeOrgId)) {
      queryClient.removeQueries({ queryKey: ['auth', 'me'] });
      router.replace('/login');
    }
  }, [isLoading, isFetching, isError, user, activeOrgId, queryClient, router]);

  let mainContent: ReactNode;
  if (isLoading) {
    mainContent = (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="h-7 w-7 animate-spin text-primary" />
      </div>
    );
  } else if (isError || !user || !activeOrgId) {
    mainContent = (
      <Card className="mx-auto max-w-md text-center">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-primary-container text-primary">
          <Lock className="h-6 w-6" aria-hidden="true" />
        </span>
        <h1 className="mt-4 text-[20px] font-bold text-on-surface">
          Sign in to access your workspace
        </h1>
        <p className="mt-2 text-[14px] text-on-surface-subtle">
          Your organisations, claimed scans, managed domains, and monitoring
          alerts are protected.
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
    mainContent = children({ user, activeOrgId });
  }

  return (
    <div className="flex min-h-screen flex-col bg-surface-subtle lg:h-screen lg:flex-row lg:overflow-hidden">
      {isAuthenticated && <DashboardSidebar />}

      <main className="flex-1 px-4 py-8 sm:px-8 lg:h-full lg:overflow-y-auto">
        <div className="mx-auto max-w-6xl space-y-4">
          {postAuthError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-lg border border-error/30 bg-error-container p-3 text-[13px] font-medium text-on-error-container"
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
            <div className="flex items-center justify-between gap-3 rounded-lg border border-pass/30 bg-pass-container p-3 text-[13px] font-medium text-on-pass-container">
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
