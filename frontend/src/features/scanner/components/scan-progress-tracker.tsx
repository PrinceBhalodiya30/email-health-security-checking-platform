'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileText,
  Loader2,
  Lock,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { StatusBadge } from '@/components/ui/badge';
import { getButtonClassName } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useAuthSession } from '@/features/auth/use-auth';
import { usePublicScanStatusQuery } from '@/features/scanner/hooks/use-public-scan';
import { ApiError, apiRequest } from '@/lib/api/client';
import {
  clearPendingClaimScan,
  getPendingClaimScan,
  getScanToken,
  removeScanToken,
} from '@/lib/auth/scan-token-store';
import { DIAGNOSTIC_CHECKS } from '@/lib/constants/checks';

type CheckStepState = 'done' | 'active' | 'waiting' | 'unavailable';

function renderCheckStepIcon(state: CheckStepState) {
  if (state === 'done') {
    return (
      <CheckCircle2 className="h-5 w-5 shrink-0 text-pass" aria-hidden="true" />
    );
  }
  if (state === 'active') {
    return (
      <Loader2
        className="h-5 w-5 shrink-0 animate-spin text-primary"
        aria-hidden="true"
      />
    );
  }
  if (state === 'unavailable') {
    return (
      <AlertTriangle
        className="h-5 w-5 shrink-0 text-warn"
        aria-hidden="true"
      />
    );
  }
  return (
    <Clock
      className="h-5 w-5 shrink-0 text-on-surface-muted"
      aria-hidden="true"
    />
  );
}

function getCheckStepLabel(state: CheckStepState) {
  if (state === 'done') {
    return 'Done';
  }
  if (state === 'active') {
    return 'Checking...';
  }
  if (state === 'unavailable') {
    return 'Not completed';
  }
  return 'Waiting';
}

function useAutoClaimOnComplete(
  scanId: string,
  status: string | undefined,
  token: string | null | undefined,
  hasUser: boolean,
) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const claimingRef = useRef(false);

  useEffect(() => {
    if (status !== 'COMPLETE' && status !== 'PARTIAL') {
      return;
    }

    const pendingClaim = getPendingClaimScan();
    if (pendingClaim !== scanId || !token || !hasUser || claimingRef.current) {
      router.replace(`/scans/${scanId}/report`);
      return;
    }

    claimingRef.current = true;
    clearPendingClaimScan();
    void (async () => {
      try {
        await apiRequest(`/scans/${encodeURIComponent(scanId)}/claim`, {
          method: 'POST',
          body: { capabilityToken: token },
        });
        removeScanToken(scanId);
        await queryClient.invalidateQueries({ queryKey: ['scans'] });
        router.replace(`/dashboard/scans/${scanId}`);
      } catch {
        router.replace(`/scans/${scanId}/report`);
      }
    })();
  }, [status, hasUser, token, router, queryClient, scanId]);
}

function computeProgressSummary(
  data:
    | {
        status?: string;
        completedChecks?: string[];
        totalChecksCount?: number;
        progressPercent?: number;
        failureReason?: string | null;
      }
    | undefined,
) {
  const isComplete =
    data?.status === 'COMPLETE' || data?.status === 'PARTIAL';
  const isFailed = data?.status === 'FAILED';
  const completedSet = new Set(data?.completedChecks ?? []);
  const totalChecks = data?.totalChecksCount ?? DIAGNOSTIC_CHECKS.length;
  const progress = data?.progressPercent ?? 0;

  let statusMessage = 'Waiting for scanner worker...';
  if (isFailed) {
    statusMessage = 'Scan failed';
  } else if (isComplete) {
    statusMessage = 'All checks complete — loading report...';
  } else if (data?.status === 'RUNNING') {
    statusMessage = `Running real DNS, HTTPS MTA-STS, and RDAP checks (${completedSet.size} of ${totalChecks} complete)...`;
  }

  const activeIndex =
    !isComplete && !isFailed && data?.status === 'RUNNING'
      ? DIAGNOSTIC_CHECKS.findIndex((c) => !completedSet.has(c.checkType))
      : -1;
  // Only checks the backend confirms as completed count as done, even after
  // the scan finishes, so this screen always matches the final report.
  const doneCount = DIAGNOSTIC_CHECKS.filter((c) =>
    completedSet.has(c.checkType),
  ).length;
  const inProgressCount = activeIndex >= 0 ? 1 : 0;
  const unavailableCount = isComplete
    ? DIAGNOSTIC_CHECKS.length - doneCount
    : 0;
  const waitingCount = Math.max(
    0,
    DIAGNOSTIC_CHECKS.length - doneCount - inProgressCount - unavailableCount,
  );

  let progressHeadline =
    'Inspecting public DNS, mail servers, and security policies';
  if (isFailed) {
    progressHeadline = data?.failureReason
      ?.toLowerCase()
      .includes("doesn't exist")
      ? "This domain doesn't exist"
      : 'Scan could not complete';
  } else if (isComplete) {
    progressHeadline = 'All checks complete — opening your audit report';
  }

  return {
    isComplete,
    isFailed,
    completedSet,
    totalChecks,
    progress,
    statusMessage,
    activeIndex,
    doneCount,
    inProgressCount,
    waitingCount,
    unavailableCount,
    progressHeadline,
  };
}

export function ScanProgressTracker({ scanId }: Readonly<{ scanId: string }>) {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const authQuery = useAuthSession();

  useEffect(() => {
    setToken(getScanToken(scanId));
  }, [scanId]);

  const statusQuery = usePublicScanStatusQuery(scanId, token ?? null);

  useAutoClaimOnComplete(
    scanId,
    statusQuery.data?.status,
    token,
    Boolean(authQuery.data),
  );

  if (token === undefined) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-16 text-center text-on-surface-muted">
        <Loader2 className="mx-auto h-7 w-7 animate-spin text-primary" />
        <p className="mt-3 text-[15px]">Verifying scan capability...</p>
      </div>
    );
  }

  if (!token) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16">
        <Card variant="elevated" className="text-center">
          <Lock className="mx-auto h-10 w-10 text-warn" aria-hidden="true" />
          <h1 className="mt-4 text-[24px] font-semibold">
            Scan Access Token Missing or Expired
          </h1>
          <p className="mt-2 text-[15px] text-on-surface-subtle">
            Public scan reports require the private capability token created
            when you started the scan in this browser session.
          </p>
          <div className="mt-6 flex justify-center">
            <Link href="/" className={getButtonClassName('primary', 'md')}>
              Run a New Scan
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  if (statusQuery.error) {
    const err = statusQuery.error;
    const isDenied = err instanceof ApiError && err.statusCode === 403;
    return (
      <div className="mx-auto max-w-2xl px-4 py-16">
        <Card variant="elevated" className="text-center">
          <AlertTriangle
            className="mx-auto h-10 w-10 text-error"
            aria-hidden="true"
          />
          <h1 className="mt-4 text-[24px] font-semibold">
            {isDenied
              ? 'Access Denied or Token Expired'
              : 'Unable to Load Scan Status'}
          </h1>
          <p className="mt-2 text-[15px] text-on-surface-subtle">
            {err instanceof Error ? err.message : 'Unexpected error occurred.'}
          </p>
          <div className="mt-6 flex justify-center">
            <Link href="/" className={getButtonClassName('primary', 'md')}>
              Run a New Scan
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  const {
    isComplete,
    isFailed,
    completedSet,
    totalChecks,
    progress,
    statusMessage,
    activeIndex,
    doneCount,
    inProgressCount,
    waitingCount,
    unavailableCount,
    progressHeadline,
  } = computeProgressSummary(statusQuery.data);
  const data = statusQuery.data;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-8 px-4 py-10 sm:px-8">
      {/* 1. Cover Header Strip (matches ScanReportBody) */}
      <section
        aria-label="Live scan metadata"
        className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start"
      >
        <div className="flex min-w-0 flex-col gap-2">
          <div className="inline-flex items-center gap-1.5 text-on-surface-muted">
            <FileText className="h-4 w-4 text-primary" aria-hidden="true" />
            <span className="text-[11px] font-semibold uppercase tracking-[0.3px]">
              Live Domain Diagnostics
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <h1 className="min-w-0 break-all font-mono text-[26px] font-bold leading-[34px] tracking-[-0.25px] text-on-surface sm:text-[32px] sm:leading-[40px]">
              {data?.domain ?? 'Loading domain...'}
            </h1>
            {data && <StatusBadge status={data.status} />}
          </div>

          <p className="text-[13px] tabular-nums text-on-surface-muted">
            {statusMessage}
          </p>
        </div>
      </section>

      {/* 2. Live Progress & Session Card (matches Executive Scorecard layout) */}
      <section
        aria-label="Scan progress summary"
        className="grid grid-cols-1 items-center gap-6 rounded-xl border border-outline-subtle bg-surface p-6 shadow-sm sm:p-7 lg:grid-cols-12 lg:gap-8"
      >
        <div className="flex flex-col gap-4 lg:col-span-5 lg:border-r lg:border-outline-subtle lg:pr-6">
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-[11px] font-semibold uppercase tracking-[0.3px] text-on-surface-muted">
              Scan Progress
            </span>
            <span className="font-mono text-[32px] font-bold leading-none tabular-nums text-on-surface">
              {progress}%
            </span>
          </div>

          <div className="h-2.5 w-full overflow-hidden rounded-full bg-surface-muted">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                isFailed ? 'bg-error' : 'bg-primary'
              }`}
              style={{ width: `${Math.max(4, progress)}%` }}
            />
          </div>

          <p className="border-t border-outline-subtle pt-2.5 text-[12px] tabular-nums text-on-surface-muted">
            {completedSet.size} of {totalChecks} checks complete
          </p>
        </div>

        <div className="flex flex-col gap-4 lg:col-span-7">
          <h2 className="text-[20px] font-semibold leading-[28px] tracking-[-0.15px] text-on-surface">
            {progressHeadline}
          </h2>
          <p className="sr-only" role="status" aria-live="polite">
            {statusMessage}
          </p>

          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-pass-container px-3 py-1 font-mono text-[12px] font-medium tabular-nums text-on-pass-container">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Done: {doneCount}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-primary-container px-3 py-1 font-mono text-[12px] font-medium tabular-nums text-on-primary-container">
              <Loader2
                className={`h-3.5 w-3.5 ${inProgressCount > 0 ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Checking: {inProgressCount}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-unassessed-container px-3 py-1 font-mono text-[12px] font-medium tabular-nums text-on-unassessed-container">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Waiting: {waitingCount}</span>
            </span>
            {unavailableCount > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-warn-container px-3 py-1 font-mono text-[12px] font-medium tabular-nums text-on-warn-container">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Not completed: {unavailableCount}</span>
              </span>
            )}
          </div>

          <div className="flex items-start gap-2.5 rounded-lg border border-outline-subtle bg-surface-subtle px-3.5 py-2.5 text-[13px] text-on-surface-subtle">
            <Lock
              className="mt-0.5 h-4 w-4 shrink-0 text-primary"
              aria-hidden="true"
            />
            <span>
              This scan is protected by a private access token stored only in
              your current browser session and expires automatically.
            </span>
          </div>
        </div>
      </section>

      {isFailed && (
        <div
          role="alert"
          className="rounded-xl border border-error/30 bg-error-container p-5 text-[14px] text-on-error-container"
        >
          <p className="text-[16px] font-semibold">{progressHeadline}</p>
          <p className="mt-1">
            {data?.failureReason ??
              'The background scanner encountered an error.'}
          </p>
          <div className="mt-3 flex flex-wrap gap-2.5">
            <Link
              href={`/scans/${scanId}/report`}
              className={getButtonClassName('secondary', 'sm')}
            >
              View Report Details
            </Link>
            <Link href="/" className={getButtonClassName('primary', 'sm')}>
              Try Another Scan
            </Link>
          </div>
        </div>
      )}

      {/* 3. Unified Diagnostic Checks List (matches ScanReportBody) */}
      <section aria-labelledby="live-checks-heading" className="flex flex-col gap-3">
        <h2
          id="live-checks-heading"
          className="text-[18px] font-semibold leading-[26px] text-on-surface"
        >
          Diagnostic Checks ({DIAGNOSTIC_CHECKS.length})
        </h2>

        <div className="divide-y divide-outline-subtle overflow-hidden rounded-xl border border-outline-subtle bg-surface">
          {DIAGNOSTIC_CHECKS.map((check, index) => {
            let stepState: CheckStepState = 'waiting';
            if (completedSet.has(check.checkType)) {
              stepState = 'done';
            } else if (isComplete) {
              stepState = 'unavailable';
            } else if (index === activeIndex) {
              stepState = 'active';
            }

            let rowClassName =
              'flex items-center justify-between gap-4 px-6 py-4 transition-colors';
            if (stepState === 'active') {
              rowClassName += ' bg-primary-container/40';
            } else if (stepState === 'waiting') {
              rowClassName += ' opacity-70';
            } else if (stepState === 'unavailable') {
              rowClassName += ' bg-warn-container/30';
            }

            let pillClassName =
              'bg-surface-muted text-on-surface-muted';
            if (stepState === 'done') {
              pillClassName = 'bg-pass-container text-on-pass-container';
            } else if (stepState === 'active') {
              pillClassName = 'bg-primary-container text-on-primary-container';
            } else if (stepState === 'unavailable') {
              pillClassName = 'bg-warn-container text-on-warn-container';
            }

            return (
              <div key={check.checkType} className={rowClassName}>
                <div className="flex min-w-0 items-center gap-3.5">
                  {renderCheckStepIcon(stepState)}
                  <div className="min-w-0">
                    <div className="text-[15px] font-semibold text-on-surface">
                      {check.label}
                    </div>
                    <p className="font-mono text-[12px] text-on-surface-muted">
                      {check.recordHint}
                    </p>
                  </div>
                </div>
                <span
                  className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-[0.3px] ${pillClassName}`}
                >
                  {getCheckStepLabel(stepState)}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      <p className="text-center text-[12px] text-on-surface-muted">
        Your report will also include Domain Basics (web IPv4/IPv6 and
        nameserver hosting details) for quick context.
      </p>
    </div>
  );
}
