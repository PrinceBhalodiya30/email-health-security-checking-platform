'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BookmarkCheck,
  Lock,
  RotateCcw,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button, getButtonClassName } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton, SkeletonCard } from '@/components/ui/skeleton';
import { Alert } from '@/components/ui/alert';
import { PublicScanCompletePopup, ReopenNextStepsButton } from '@/features/reports/components/scan-complete-popup';
import { useScanPopupVisibility } from '@/features/reports/use-scan-popup-visibility';
import { PublicPlanSummary } from '@/features/reports/components/public-plan-summary';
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
        <p className="mt-2 text-body text-on-surface-subtle">{message}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/" className={getButtonClassName('primary', 'md')}>
            Run a New Scan
          </Link>
          <Link
            href="/dashboard"
            className={getButtonClassName('secondary', 'md')}
          >
            Sign in to your dashboard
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

  const reportQuery = usePublicScanReportQuery(scanId, token ?? null);
  const popup = useScanPopupVisibility(scanId, Boolean(reportQuery.data));

  const claimMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ scanId: string; alreadyClaimed: boolean }>(
        `/scans/${encodeURIComponent(scanId)}/claim`,
        {
          method: 'POST',
          body: {
            capabilityToken: token ?? '',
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
        err instanceof Error ? err.message : 'We couldn’t save this report to your account. Please try again.',
      );
    },
  });

  const handleSaveAndClaim = async () => {
    setClaimError(null);
    try {
      await apiRequest('/auth/me');
      claimMutation.mutate();
    } catch {
      savePendingClaimScan(scanId);
      router.push(`/login?claim=${encodeURIComponent(scanId)}`);
    }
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
      <div role="status" className="mx-auto max-w-6xl space-y-4 px-4 py-10 sm:px-8">
        <span className="sr-only">Loading security report…</span>
        <Skeleton className="h-10 w-1/2" />
        <SkeletonCard />
        <SkeletonCard />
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
            ? 'This report link has expired'
            : 'We couldn’t load this report'
        }
        message={
          err instanceof Error ? err.message : 'Something went wrong on our side. Please try again, or run a new scan.'
        }
      />
    );
  }

  const report = reportQuery.data;
  if (!report) {
    return null;
  }
  const needsAttention = report.checks.filter((c) => c.status === 'FAIL' || c.status === 'WARN' || c.status === 'WARNING').length;

  return (
    <div className="mx-auto max-w-7xl space-y-4 px-4 py-10 pb-24 sm:px-8 sm:pb-10">
      {claimError && (
        <Alert variant="error">{claimError}</Alert>
      )}

      <div className="sm:sticky sm:top-2 sm:z-20" data-testid="report-account-banner">
      <Alert
        variant="info"
        title={
          needsAttention > 0
            ? `${needsAttention} check${needsAttention === 1 ? '' : 's'} need attention`
            : 'Keep this domain protected'
        }
        action={
          <Button size="sm" variant="secondary" disabled={claimMutation.isPending} onClick={handleSaveAndClaim}>
            Save with an account
          </Button>
        }
      >
        This report is private to this browser. With a free account you can save it, track your score over time,
        and follow the Fix Wizard (add Protect anytime for automated alerts).
      </Alert>
      </div>

      <ScanReportBody
        report={report}
        enteredDomain={enteredDomain}
        scanToken={token ?? null}
        planPanel={
          <PublicPlanSummary
            footer={
              <Button variant="secondary" size="sm" disabled={claimMutation.isPending} onClick={handleSaveAndClaim}>
                Create a free account to get started
              </Button>
            }
          />
        }
        pdfPath={`/public/scans/${encodeURIComponent(report.scanId)}/report.pdf`}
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
                  : 'Save this report (free)'}
              </span>
            </Button>
            <Link href="/" className={getButtonClassName('secondary', 'sm')}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              <span>Run New Scan</span>
            </Link>
            <ReopenNextStepsButton controls={popup} />
          </>
        }
      />

      <PublicScanCompletePopup report={report} controls={popup} onSave={handleSaveAndClaim} />

      {/* Phones: show persistent action once the popup is dismissed so two bottom bars never stack. */}
      {!popup.open && (
        <div
          data-testid="report-sticky-cta"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-outline-subtle bg-surface/95 px-4 py-3 backdrop-blur sm:hidden"
        >
          <Button
            className="w-full"
            disabled={claimMutation.isPending}
            onClick={handleSaveAndClaim}
          >
            {needsAttention > 0
              ? `Save & fix ${needsAttention} issue${needsAttention === 1 ? '' : 's'}`
              : 'Save with an account'}
          </Button>
        </div>
      )}
    </div>
  );
}
