import { PublicFooter } from '@/components/layout/public-footer';
import { PublicNavbar } from '@/components/layout/public-navbar';
import { ScanProgressTracker } from '@/features/scanner/components/scan-progress-tracker';

export default async function ScanProgressPage({
  params,
}: Readonly<{
  params: Promise<{ scanId: string }>;
}>) {
  const { scanId } = await params;

  return (
    <div className="flex min-h-screen flex-col">
      <PublicNavbar />
      <main id="main-content" tabIndex={-1} className="outline-none flex-1 bg-surface-subtle">
        <ScanProgressTracker scanId={scanId} />
      </main>
      <PublicFooter />
    </div>
  );
}
