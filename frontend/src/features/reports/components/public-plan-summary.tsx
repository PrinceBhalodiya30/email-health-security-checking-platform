'use client';

import { ClipboardList, ShieldCheck, Wrench } from 'lucide-react';
import type { ReactNode } from 'react';
import { Card } from '@/components/ui/card';
import { usePricing } from '@/features/billing/api/pricing.api';
import { formatMoney } from '@/features/billing/money';
import {
  DONE_FOR_YOU_SUMMARY,
  FREE_SUMMARY,
  PROTECT_SUMMARY,
} from '../utils/plan-copy';
import { PlanOption } from './plan-option';

/**
 * Compact plan overview for signed-out reports (public and shared). It explains what each plan is and
 * what it costs, makes no claim about this domain's state, and links nowhere that needs an account
 * other than through the `footer` the caller provides.
 */
export function PublicPlanSummary({ footer }: Readonly<{ footer?: ReactNode }>) {
  const { pricing, loaded, isError } = usePricing();
  const price = (minor: number) => (loaded ? formatMoney(minor) : isError ? 'Price unavailable' : '…');

  return (
    <Card aria-labelledby="public-plans-title" className="print:hidden">
      <h2 id="public-plans-title" className="text-h3 font-semibold text-on-surface">
        What you can do next
      </h2>
      <p className="mt-1 text-body-sm text-on-surface-muted">
        Fixing problems yourself is always free. Paid options add hands-on help or ongoing monitoring. You
        will choose a domain and confirm any price before paying.
      </p>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <PlanOption
          tone="free"
          icon={<Wrench className="h-5 w-5" aria-hidden="true" />}
          name="Free Check"
          price={formatMoney(0)}
          priceNote="always free"
          points={[FREE_SUMMARY]}
        />
        <PlanOption
          tone="paid"
          icon={<ClipboardList className="h-5 w-5" aria-hidden="true" />}
          name="Done for You"
          price={price(pricing.doneForYou.amountMinor)}
          priceNote="one-time, per domain"
          points={[DONE_FOR_YOU_SUMMARY]}
        />
        <PlanOption
          tone="paid"
          icon={<ShieldCheck className="h-5 w-5" aria-hidden="true" />}
          name="Protect"
          price={price(pricing.protect.unitAmountMinor)}
          priceNote="per protected domain, per month"
          points={[PROTECT_SUMMARY, `Up to ${pricing.protect.maxDomains} protected domains per workspace.`]}
        />
      </div>
      {footer && <div className="mt-4">{footer}</div>}
    </Card>
  );
}
