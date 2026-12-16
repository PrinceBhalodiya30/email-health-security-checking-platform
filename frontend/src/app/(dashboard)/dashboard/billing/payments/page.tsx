"use client";

import { BillingTabs } from "@/features/billing/components/billing-tabs";
import { PaymentHistory } from "@/features/billing/components/payment-history";

export default function PaymentHistoryPage() {
  return (
    <div className="space-y-6">
      <BillingTabs />
      <PaymentHistory />
    </div>
  );
}
