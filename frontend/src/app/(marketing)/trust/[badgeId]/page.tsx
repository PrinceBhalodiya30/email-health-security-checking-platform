import type { Metadata } from 'next';
import { PublicFooter } from '@/components/layout/public-footer';
import { PublicNavbar } from '@/components/layout/public-navbar';
import { PublicTrustView } from '@/features/trust-badge/public-trust-view';

// Do not let search engines build a directory of badge pages.
export const metadata: Metadata = {
  title: 'Email security badge — Sendora',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function TrustPage({
  params,
}: Readonly<{ params: Promise<{ badgeId: string }> }>) {
  const { badgeId } = await params;
  return (
    <div className="flex min-h-screen flex-col">
      <PublicNavbar />
      <main id="main-content" tabIndex={-1} className="outline-none flex-1 bg-surface-subtle">
        <div className="mx-auto max-w-2xl px-4 py-12">
          <PublicTrustView badgeId={badgeId} />
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
