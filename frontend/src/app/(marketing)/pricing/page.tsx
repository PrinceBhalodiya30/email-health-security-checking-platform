import type { Metadata } from 'next';
import { PublicFooter } from '@/components/layout/public-footer';
import { PublicNavbar } from '@/components/layout/public-navbar';
import { PricingOffers } from '@/features/marketing/components/pricing-offers';

export const metadata: Metadata = {
  alternates: { canonical: '/pricing' },
  title: 'Plans — Sendora',
  description:
    'Sendora Free Check for self-service diagnosis and fixing, Done for You implementation, and Protect for ongoing monitoring of the domains you choose.',
};

export default function PricingPage() {
  return (
    <div className="flex min-h-screen flex-col bg-surface-subtle text-on-surface">
      <PublicNavbar />
      <main id="main-content" tabIndex={-1} className="outline-none flex-1 py-10 sm:py-14">
        <PricingOffers />
      </main>
      <PublicFooter />
    </div>
  );
}
