import type { Metadata } from 'next';
import { PageHeader } from '@/components/ui/page-header';
import { TrustBadgePanel } from '@/features/trust-badge/trust-badge-panel';

export const metadata: Metadata = { title: 'Store Trust Badge — Sendora' };

export default function TrustBadgePage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Store Trust Badge"
        description="Show customers your email security grade. Add the badge to your Shopify footer or any website; it updates automatically after every successful scan."
      />
      <TrustBadgePanel />
    </div>
  );
}
