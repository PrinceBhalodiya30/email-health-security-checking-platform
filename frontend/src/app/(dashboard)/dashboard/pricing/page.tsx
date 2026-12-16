"use client";

import { PageHeader } from "@/components/ui/page-header";
import { PricingOffers } from "@/features/marketing/components/pricing-offers";

/** In-dashboard Plans & pricing view so authenticated users stay inside the dashboard shell. */
export default function DashboardPricingPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Plans and pricing"
        description="Compare Free Check, Done for You, and Sendora Protect for your active workspace."
      />
      <PricingOffers inDashboard />
    </div>
  );
}
