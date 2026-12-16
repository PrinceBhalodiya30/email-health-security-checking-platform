'use client';

import { useQuery } from '@tanstack/react-query';
import { ClipboardList, ShieldCheck, Wrench } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { getButtonClassName } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import type { PaginatedResponse } from '@/components/ui/pagination';
import { usePricing } from '@/features/billing/api/pricing.api';
import { billingPermission } from '@/features/billing/billing-state';
import { formatMoney } from '@/features/billing/money';
import { useEntitlements } from '@/features/billing/use-billing';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { apiRequest } from '@/lib/api/client';
import type { PublicScanReportResponse } from '@/types/public-scan';
import {
  checksNeedingAttention,
  domainOrderReadiness,
  topRecommendationTitles,
} from '../utils/plan-panel';

interface DomainRow {
  id: string;
  name: string;
  isVerified: boolean;
}

function Option({
  icon,
  name,
  price,
  priceNote,
  points,
  footer,
  tone,
}: Readonly<{
  icon: ReactNode;
  name: string;
  price: string;
  priceNote: string;
  points: string[];
  footer: ReactNode;
  tone: 'free' | 'paid';
}>) {
  return (
    <section
      aria-label={name}
      className={`flex flex-col rounded-lg border p-4 ${
        tone === 'free' ? 'border-pass/30 bg-pass-container/30' : 'border-outline-subtle bg-surface'
      }`}
    >
      <div className="flex items-center gap-2 text-primary">{icon}</div>
      <h3 className="mt-2 text-body font-semibold text-on-surface">{name}</h3>
      <p className="mt-0.5 text-body-sm text-on-surface">
        <span className="font-bold">{price}</span>{' '}
        <span className="text-on-surface-muted">{priceNote}</span>
      </p>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-body-sm text-on-surface-subtle">
        {points.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
      <div className="mt-auto pt-4">{footer}</div>
    </section>
  );
}

/**
 * Shows the three plans next to the report, in context: what you can fix yourself for free, what
 * Done for You covers, and what Protect adds. Entitlement-aware (nothing is claimed as active
 * unless the backend says so) and role-aware (only the workspace owner can buy).
 */
export function ReportPlanPanel({
  report,
}: Readonly<{ report: PublicScanReportResponse }>) {
  const { activeWorkspace, role } = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id ?? null;
  const { pricing } = usePricing();
  const entitlements = useEntitlements(workspaceId).data;
  const domains = useQuery({
    queryKey: ['protected-domains-list', workspaceId],
    queryFn: () => apiRequest<PaginatedResponse<DomainRow>>('/domains?page=1&limit=100'),
    enabled: Boolean(workspaceId),
  });

  if (report.status === 'FAILED' || !entitlements) return null;

  const isOwner = billingPermission(role) === 'MANAGE';
  const attention = checksNeedingAttention(report.checks);
  const hasIssues = attention.length > 0;
  const hasProtect = entitlements.tier === 'PROTECT';
  const readiness = domainOrderReadiness(report.domain, domains.data?.items ?? []);
  const topFixes = topRecommendationTitles(report.recommendations);
  const dfyPrice = formatMoney(pricing.doneForYou.amountMinor);
  const protectPrice = formatMoney(pricing.protect.unitAmountMinor);
  const ownerOnly = (
    <p className="text-caption text-on-surface-muted">
      Billing is handled by the workspace owner. Ask them to set this up.
    </p>
  );

  let dfyFooter: ReactNode = ownerOnly;
  if (isOwner) {
    if (readiness.kind === 'ready') {
      dfyFooter = (
        <Link
          href={`/dashboard/orders/new?domainId=${encodeURIComponent(readiness.domainId)}`}
          className={getButtonClassName('secondary', 'sm', 'w-full')}
        >
          Order for {report.domain}
        </Link>
      );
    } else {
      dfyFooter = (
        <div className="space-y-2">
          <p className="text-caption text-on-surface-muted">
            {readiness.kind === 'unverified'
              ? 'Verify that you own this domain first.'
              : 'Save and verify this domain in your workspace first.'}
          </p>
          <Link
            href={readiness.kind === 'unverified' ? `/dashboard/domains/${readiness.domainId}` : '/dashboard/domains'}
            className={getButtonClassName('secondary', 'sm', 'w-full')}
          >
            {readiness.kind === 'unverified' ? 'Verify ownership' : 'Go to domains'}
          </Link>
        </div>
      );
    }
  }

  let protectFooter: ReactNode = ownerOnly;
  if (hasProtect) {
    protectFooter = (
      <div className="space-y-2">
        <p className="text-caption text-on-surface-muted">
          Protect is active for this workspace. Check that this domain is one of your protected domains.
        </p>
        <Link
          href="/dashboard/protected-domains"
          className={getButtonClassName('secondary', 'sm', 'w-full')}
        >
          Manage protected domains
        </Link>
      </div>
    );
  } else if (isOwner) {
    protectFooter = (
      <Link
        href="/dashboard/protected-domains"
        className={getButtonClassName('secondary', 'sm', 'w-full')}
      >
        Choose domains to protect
      </Link>
    );
  }

  return (
    <Card aria-labelledby="report-plans-title" className="print:hidden">
      <h2 id="report-plans-title" className="text-h3 font-semibold text-on-surface">
        {hasIssues ? `Your options for these ${attention.length} finding${attention.length === 1 ? '' : 's'}` : 'Keep this domain healthy'}
      </h2>
      <p className="mt-1 text-body-sm text-on-surface-muted">
        {hasIssues
          ? 'You can fix everything yourself for free. Paid options add hands-on help or ongoing checks.'
          : 'Nothing needs fixing right now. Protect re-checks on a schedule and alerts you if something changes.'}
      </p>
      {hasIssues && topFixes.length > 0 && (
        <p className="mt-2 text-body-sm text-on-surface-subtle">
          Start with: {topFixes.join('; ')}.
        </p>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        {hasIssues && (
          <Option
            tone="free"
            icon={<Wrench className="h-5 w-5" aria-hidden="true" />}
            name="Free Check: fix it yourself"
            price={formatMoney(0)}
            priceNote="always free"
            points={[
              'Most failed DNS checks (SPF, DKIM, DMARC) are fixed by adding or editing a DNS record.',
              'The Fix Wizard gives you the exact record and where to put it.',
              'Re-scan as often as you like to confirm each fix.',
            ]}
            footer={
              <Link
                href={`/dashboard/fix-wizard/${encodeURIComponent(report.scanId)}`}
                className={getButtonClassName('primary', 'sm', 'w-full')}
              >
                Open the Fix Wizard
              </Link>
            }
          />
        )}
        {hasIssues && (
          <Option
            tone="paid"
            icon={<ClipboardList className="h-5 w-5" aria-hidden="true" />}
            name="Done for You"
            price={dfyPrice}
            priceNote="one-time, per domain"
            points={[
              'We review this scan with you and agree which fixes to make.',
              'We implement the agreed email security DNS fixes.',
              'You follow progress and get a before and after report.',
              'Some findings depend on your email or hosting provider and may be outside the agreed scope.',
            ]}
            footer={dfyFooter}
          />
        )}
        <Option
          tone="paid"
          icon={<ShieldCheck className="h-5 w-5" aria-hidden="true" />}
          name="Protect"
          price={protectPrice}
          priceNote="per protected domain, per month"
          points={[
            'Scheduled monitoring of the domains you choose.',
            'Continuous DMARC report processing.',
            'Lookalike-domain monitoring and security alerts.',
            'Score history and reports.',
            'Starts only after your payment is confirmed.',
          ]}
          footer={protectFooter}
        />
      </div>
    </Card>
  );
}
