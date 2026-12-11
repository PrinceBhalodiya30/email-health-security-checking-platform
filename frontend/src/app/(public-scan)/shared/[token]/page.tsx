import { PublicFooter } from '@/components/layout/public-footer';
import { PublicNavbar } from '@/components/layout/public-navbar';
import { SharedReportView } from '@/features/reports/components/shared-report-view';

export default async function SharedReportPage({
  params,
}: Readonly<{
  params: Promise<{ token: string }>;
}>) {
  const { token } = await params;

  return (
    <div className="flex min-h-screen flex-col">
      <PublicNavbar />
      <main className="flex-1 bg-surface-subtle">
        <SharedReportView token={token} />
      </main>
      <PublicFooter />
    </div>
  );
}
