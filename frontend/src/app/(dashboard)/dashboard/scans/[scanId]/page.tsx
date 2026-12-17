'use client';

import { Breadcrumbs } from '@/components/ui/page-header';
import { Skeleton, SkeletonCard } from '@/components/ui/skeleton';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Wrench } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { getButtonClassName } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ShareReportControl } from '@/features/reports/components/share-report-control';
import { FindingRowActions } from '@/features/reports/components/finding-row-actions';
import { ReportPlanPanel } from '@/features/reports/components/report-plan-panel';
import { ReopenNextStepsButton, ScanCompletePopup } from '@/features/reports/components/scan-complete-popup';
import { useScanPopupVisibility } from '@/features/reports/use-scan-popup-visibility';
import { ScanReportBody } from '@/features/reports/components/scan-report-body';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { apiRequest } from '@/lib/api/client';
import { PublicScanReportResponse } from '@/types/public-scan';

function AuthenticatedScanReportContent({ scanId }: Readonly<{ scanId: string }>) {
  const { canEdit } = useActiveWorkspace();
  const reportQuery = useQuery({
    queryKey: ['authenticated-scan-report', scanId],
    queryFn: () =>
      apiRequest<PublicScanReportResponse>(`/scans/${scanId}/report`),
  });

  const popup = useScanPopupVisibility(scanId, Boolean(reportQuery.data));

  if (reportQuery.isLoading) {
    return (
      <div role="status" className="space-y-4">
        <span className="sr-only">Loading scan report…</span>
        <Skeleton className="h-9 w-1/2" />
        <SkeletonCard />
        <SkeletonCard />
      </div>
    );
  }

  if (reportQuery.error || !reportQuery.data) {
    return (
      <Card className="mx-auto max-w-xl text-center">
        <AlertTriangle
          className="mx-auto h-10 w-10 text-error"
          aria-hidden="true"
        />
        <h1 className="mt-4 text-h2 font-bold text-on-surface">
          Unable to Load Scan Report
        </h1>
        <p className="mt-2 text-body text-on-surface-subtle">
          {reportQuery.error instanceof Error
            ? reportQuery.error.message
            : 'Scan report not found or you do not have access.'}
        </p>
        <div className="mt-6 flex justify-center">
          <Link
            href="/dashboard"
            className={getButtonClassName('secondary', 'md')}
          >
            Back to Dashboard
          </Link>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
    <Breadcrumbs items={[{ label: 'Scans', href: '/dashboard/scans' }, { label: reportQuery.data.domain }]} />
    <ScanReportBody
      report={reportQuery.data}
      pdfPath={`/scans/${encodeURIComponent(scanId)}/report.pdf`}
      planPanel={<ReportPlanPanel report={reportQuery.data} />}
      fixActions={(checkType) => <FindingRowActions report={reportQuery.data} checkType={checkType} />}
      actions={
        <>
          <Link
            href="/dashboard"
            className={getButtonClassName('secondary', 'sm')}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Dashboard</span>
          </Link>
          <Link
            href={`/dashboard/fix-wizard/${scanId}`}
            className={getButtonClassName('primary', 'sm')}
          >
            <Wrench className="h-4 w-4" aria-hidden="true" />
            <span>Guided Fix Wizard</span>
          </Link>
          {canEdit && <ShareReportControl scanId={scanId} />}
          <ReopenNextStepsButton controls={popup} />
        </>
      }
    />
    <ScanCompletePopup report={reportQuery.data} controls={popup} />
    </div>
  );
}

export default function DashboardScanReportPage() {
  const params = useParams<{ scanId: string }>();

  return (
    <AuthenticatedScanReportContent scanId={params.scanId} />
  );
}
