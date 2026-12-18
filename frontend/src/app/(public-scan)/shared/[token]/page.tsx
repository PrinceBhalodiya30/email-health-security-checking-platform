import type { Metadata } from 'next';
import { PublicFooter } from '@/components/layout/public-footer';
import { PublicNavbar } from '@/components/layout/public-navbar';
import { SharedReportView } from '@/features/reports/components/shared-report-view';

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function SharedReportPage({
  params,
}: Readonly<{
  params: Promise<{ token: string }>;
}>) {
  const { token } = await params;

  return (
    <div className="flex min-h-screen flex-col">
      <PublicNavbar />
      <main id="main-content" tabIndex={-1} className="outline-none flex-1 bg-surface-subtle">
        <SharedReportView token={token} />
      </main>
      <PublicFooter />
    </div>
  );
}
