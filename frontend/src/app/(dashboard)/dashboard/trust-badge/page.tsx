import type { Metadata } from 'next';
import { PageHeader } from '@/components/ui/page-header';
import { TrustBadgePanel } from '@/features/trust-badge/trust-badge-panel';

export const metadata: Metadata = { title: 'Store Trust Badge — Sendora' };

export default function TrustBadgePage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Store Trust Badge"
        description="Optional footer badge showing shoppers that order and support emails from your store are verified and protected against spoofing. Updates automatically after every successful scan."
      />
      <TrustBadgePanel />
    </div>
  );
}
