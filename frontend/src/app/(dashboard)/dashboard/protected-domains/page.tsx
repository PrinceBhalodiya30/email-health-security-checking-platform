'use client';

import { BillingTabs } from '@/features/billing/components/billing-tabs';
import { ProtectedDomainsPage } from '@/features/billing/components/protected-domains-page';

export default function ProtectedDomainsRoute() {
  return (
    <div className="space-y-6">
      <BillingTabs />
      <ProtectedDomainsPage />
    </div>
  );
}
