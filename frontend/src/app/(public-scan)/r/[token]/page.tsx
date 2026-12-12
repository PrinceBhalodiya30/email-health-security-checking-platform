import { BrandedReportView } from '@/features/pro/components/branded-report-view';

export const metadata = {
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function BrandedReportPage({
  params,
}: Readonly<{ params: Promise<{ token: string }> }>) {
  const { token } = await params;
  // Deliberately no DomainPulse navbar: the page is the agency's, not ours.
  return (
    <main className="min-h-screen bg-white text-gray-900">
      <BrandedReportView token={token} />
    </main>
  );
}
