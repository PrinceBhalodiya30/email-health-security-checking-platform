'use client';

import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Clock, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { getButtonClassName } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PublicPlanSummary } from '@/features/reports/components/public-plan-summary';
import { ScanReportBody } from '@/features/reports/components/scan-report-body';
import { ApiError, apiRequest } from '@/lib/api/client';
import { PublicScanReportResponse } from '@/types/public-scan';

/** Reads the (non-secret) expiry out of the token for display only; the server enforces it. */
export function readShareExpiry(token: string): Date | null {
  try {
    const body = token.split('.')[0] ?? '';
    const normalised = body.replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(normalised)) as { e?: unknown };
    return typeof payload.e === 'number' ? new Date(payload.e) : null;
  } catch {
    return null;
  }
}

export function SharedReportView({ token }: Readonly<{ token: string }>) {
  const query = useQuery({
    queryKey: ['shared-report', token],
    retry: false,
    queryFn: () =>
      apiRequest<PublicScanReportResponse>(
        `/public/shared-reports/${encodeURIComponent(token)}`,
        { skipAuthRefresh: true },
      ),
  });

  if (query.isLoading) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-on-surface-muted">
        <Loader2 className="h-7 w-7 animate-spin text-primary" />
        <p className="mt-3 text-body">Loading shared report...</p>
      </div>
    );
  }

  if (query.error || !query.data) {
    const status = query.error instanceof ApiError ? query.error.statusCode : 0;
    const gone = status === 410;
    return (
      <div className="mx-auto max-w-2xl px-4 py-16">
        <Card variant="elevated" className="text-center" data-testid="shared-report-error">
          {gone ? (
            <Clock className="mx-auto h-10 w-10 text-warn" aria-hidden="true" />
          ) : (
            <AlertTriangle className="mx-auto h-10 w-10 text-error" aria-hidden="true" />
          )}
          <h1 className="mt-4 text-[24px] font-semibold">
            {gone ? 'This report link is no longer available' : 'This report link is not valid'}
          </h1>
          <p className="mt-2 text-body text-on-surface-subtle">
            {gone
              ? 'It has expired or was revoked by the person who shared it. Ask them to send a new link.'
              : 'The link may be incomplete or mistyped. Ask the sender to share it again.'}
          </p>
          <div className="mt-6 flex justify-center">
            <Link href="/" className={getButtonClassName('primary', 'md')}>
              Run your own free scan
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  const expiry = readShareExpiry(token);
  return (
    <>
      <div
        className="border-b border-outline-subtle bg-surface-muted px-4 py-2 text-center text-body-sm text-on-surface-subtle"
        data-testid="shared-report-banner"
      >
        Shared read-only report
        {expiry ? ` · link expires ${expiry.toLocaleDateString('en-GB')}` : ''}
      </div>
      <ScanReportBody
        report={query.data}
        readOnly
        planPanel={
          <PublicPlanSummary
            footer={
              <Link href="/" className={getButtonClassName('secondary', 'sm')}>
                Scan your own domain for free
              </Link>
            }
          />
        }
        pdfPath={`/public/shared-reports/${encodeURIComponent(token)}/pdf`}
      />
    </>
  );
}
