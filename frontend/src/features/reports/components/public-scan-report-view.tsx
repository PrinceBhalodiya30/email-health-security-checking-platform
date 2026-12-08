'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BookmarkCheck,
  Loader2,
  Lock,
  RotateCcw,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button, getButtonClassName } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useAuthSession } from '@/features/auth/use-auth';
import { ScanReportBody } from '@/features/reports/components/scan-report-body';
import { usePublicScanReportQuery } from '@/features/scanner/hooks/use-public-scan';
import { ApiError, apiRequest } from '@/lib/api/client';
import {
  getEnteredDomain,
  getScanToken,
  removeScanToken,
  savePendingClaimScan,
} from '@/lib/auth/scan-token-store';

function ReportNoticeCard({
  icon,
  title,
  message,
}: Readonly<{
  icon: React.ReactNode;
  title: string;
  message: string;
}>) {
  return (
    <div className="mx-auto max-w-2xl px-4 py-16">
      <Card variant="elevated" className="text-center">
        {icon}
        <h1 className="mt-4 text-[24px] font-semibold">{title}</h1>
        <p className="mt-2 text-[15px] text-on-surface-subtle">{message}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/" className={getButtonClassName('primary', 'md')}>
            Run a New Scan
          </Link>
          <Link
            href="/dashboard"
            className={getButtonClassName('secondary', 'md')}
          >
            Go to Dashboard
          </Link>
        </div>
      </Card>
    </div>
  );
}

export function PublicScanReportView({
  scanId,
}: Readonly<{ scanId: string }>) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [enteredDomain, setEnteredDomain] = useState<string | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);

  useEffect(() => {
    setToken(getScanToken(scanId));
    setEnteredDomain(getEnteredDomain(scanId));
  }, [scanId]);

  const authQuery = useAuthSession();
  const reportQuery = usePublicScanReportQuery(scanId, token ?? null);

  const activeOrgId =
    authQuery.data?.activeOrganisationId ??
    authQuery.data?.defaultOrganisationId ??
    authQuery.data?.memberships?.[0]?.organisationId ??
    '';

  const claimMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ scanId: string; alreadyClaimed: boolean }>(
        `/scans/${encodeURIComponent(scanId)}/claim`,
        {
          method: 'POST',
          body: {
            capabilityToken: token ?? '',
            organisationId: activeOrgId,
          },
        },
      ),
    onSuccess: () => {
      removeScanToken(scanId);
      void queryClient.invalidateQueries({ queryKey: ['scans'] });
      router.push(`/dashboard/scans/${scanId}`);
    },
    onError: (err: unknown) => {
      setClaimError(
        err instanceof Error ? err.message : 'Unable to claim scan.',
      );
    },
  });

  const handleSaveAndClaim = () => {
    setClaimError(null);
    if (authQuery.data && activeOrgId) {
      claimMutation.mutate();
      return;
    }
    savePendingClaimScan(scanId);
    router.push(`/login?claim=${encodeURIComponent(scanId)}`);
  };

  useEffect(() => {
    if (
      reportQuery.error instanceof ApiError &&
      reportQuery.error.statusCode === 409
    ) {
      router.replace(`/scans/${scanId}`);
    }
  }, [reportQuery.error, router, scanId]);

  if (token === undefined || reportQuery.isLoading) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-16 text-center text-on-surface-muted">
        <Loader2 className="mx-auto h-7 w-7 animate-spin text-primary" />
        <p className="mt-3 text-[15px]">Loading security report...</p>
      </div>
    );
  }

  if (!token) {
    return (
      <ReportNoticeCard
        icon={
          <Lock className="mx-auto h-10 w-10 text-warn" aria-hidden="true" />
        }
        title="Report Access Token Required"
        message="Public scan reports require the private capability token from the browser session that created the scan."
      />
    );
  }

  if (reportQuery.error) {
    const err = reportQuery.error;
    const isDenied = err instanceof ApiError && err.statusCode === 403;
    return (
      <ReportNoticeCard
        icon={
          <AlertTriangle
            className="mx-auto h-10 w-10 text-error"
            aria-hidden="true"
          />
        }
        title={
          isDenied
            ? 'Report Access Denied or Expired'
            : 'Unable to Load Report'
        }
        message={
          err instanceof Error ? err.message : 'Unexpected error occurred.'
        }
      />
    );
  }

  const report = reportQuery.data;
  if (!report) {
    return null;
  }

  return (
    <div className="mx-auto max-w-6xl space-y-4 px-4 py-10 sm:px-8">
      {claimError && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] font-medium text-on-error-container"
        >
          {claimError}
        </div>
      )}

      <ScanReportBody
        report={report}
        enteredDomain={enteredDomain}
        actions={
          <>
            <Button
              variant="primary"
              size="sm"
              disabled={claimMutation.isPending}
              onClick={handleSaveAndClaim}
            >
              <BookmarkCheck className="h-4 w-4" aria-hidden="true" />
              <span>
                {claimMutation.isPending
                  ? 'Saving...'
                  : 'Save & Claim to Workspace'}
              </span>
            </Button>
            <Link href="/" className={getButtonClassName('secondary', 'sm')}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              <span>Run New Scan</span>
            </Link>
          </>
        }
      />
    </div>
  );
}
