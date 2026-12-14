import { PublicFooter } from '@/components/layout/public-footer';
import { PublicNavbar } from '@/components/layout/public-navbar';
import { PublicScanReportView } from '@/features/reports/components/public-scan-report-view';

export default async function PublicScanReportPage({
  params,
}: Readonly<{
  params: Promise<{ scanId: string }>;
}>) {
  const { scanId } = await params;

  return (
    <div className="flex min-h-screen flex-col">
      <PublicNavbar />
      <main id="main-content" tabIndex={-1} className="outline-none flex-1 bg-surface-subtle">
        <PublicScanReportView scanId={scanId} />
      </main>
      <PublicFooter />
    </div>
  );
}
