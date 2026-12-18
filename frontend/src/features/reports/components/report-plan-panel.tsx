'use client';

import { useQuery } from '@tanstack/react-query';
import { ClipboardList, ShieldCheck, Wrench } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button, getButtonClassName } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { SkeletonRows } from '@/components/ui/skeleton';
import { usePricing } from '@/features/billing/api/pricing.api';
import {
  deriveProtectionState,
  PROTECTION_LABEL,
  SUBSCRIPTION_STATUS_LABEL,
} from '@/features/billing/billing-state';
import { formatMoney } from '@/features/billing/money';
import { useEntitlements } from '@/features/billing/use-billing';
import { ORDER_STATUS_LABEL } from '@/features/done-for-you/order-labels';
import { apiRequest } from '@/lib/api/client';
import type { PublicScanReportResponse } from '@/types/public-scan';
import {
  DONE_FOR_YOU_POINTS,
  freePoints,
  protectPoints,
} from '../utils/plan-copy';
import {
  findingActions,
  findingSeverity,
  reportCondition,
  summariseChecks,
  topRecommendationTitles,
} from '../utils/plan-panel';
import { wizardHref } from '../utils/wizard-link';
import { useDomainPlanState } from '../use-domain-plan-state';
import { PlanOption } from './plan-option';

interface MonitoringFacts {
  enabled: boolean;
  active: boolean;
}

const CHECK_LABEL: Record<string, string> = {
  MTA_STS: 'MTA-STS',
  TLS_RPT: 'TLS-RPT',
  DNSSEC: 'DNSSEC',
};
const checkLabel = (t: string) => CHECK_LABEL[t] ?? t;

/**
 * Shows the three plans next to the report, in context. Entitlement-aware (nothing is claimed as
 * active unless the backend says so), role-aware (only the workspace owner can buy), and honest about
 * what each plan does: Done for You is suggested for serious failed findings (never for warnings
 * alone) and Protect is described as monitoring, not repair.
 */
export function ReportPlanPanel({
  report,
}: Readonly<{ report: PublicScanReportResponse }>) {
  const { workspaceId, isOwner, readiness, matchedDomain, openOrder } = useDomainPlanState(report.domain);
  const { pricing, loaded: pricingLoaded, isError: pricingError } = usePricing();
  const entitlementsQuery = useEntitlements(workspaceId);
  const entitlements = entitlementsQuery.data;

  const hasProtect = entitlements?.tier === 'PROTECT';
  const monitoring = useQuery({
    queryKey: ['protection-monitoring', workspaceId, matchedDomain?.id],
    queryFn: () => apiRequest<MonitoringFacts>(`/domains/${matchedDomain?.id}/monitoring`),
    enabled: Boolean(workspaceId && matchedDomain?.isVerified && hasProtect),
    staleTime: 15_000,
  });

  if (report.status === 'FAILED') return null;

  const summary = summariseChecks(report.checks);
  const condition = reportCondition(summary);
  const severity = findingSeverity(summary, report.recommendations);
  const actions = findingActions(report.checks, report.recommendations);
  const findingCount = summary.failed + summary.warnings;
  const topFixes = topRecommendationTitles(report.recommendations);

  const priceLabel = (minor: number) =>
    pricingLoaded ? formatMoney(minor) : pricingError ? 'Price unavailable' : '…';
  const dfyPrice = priceLabel(pricing.doneForYou.amountMinor);
  const protectPrice = priceLabel(pricing.protect.unitAmountMinor);
  const dfyAvailable = pricingLoaded && pricing.doneForYou.available !== false;
  const protectAvailable = pricingLoaded && pricing.protect.available !== false;
  const pricingNote = !pricingLoaded
    ? pricingError
      ? 'Current prices could not be loaded, so purchase links are hidden for now.'
      : 'Loading current prices…'
    : null;

  if (!workspaceId || entitlementsQuery.isLoading) {
    return (
      <Card aria-labelledby="report-plans-title" className="print:hidden">
        <h2 id="report-plans-title" className="text-h3 font-semibold text-on-surface">
          Your options
        </h2>
        <div className="mt-3">
          <SkeletonRows rows={3} label="Loading your plan options" />
        </div>
      </Card>
    );
  }

  const entitlementsFailed = !entitlements;

  const ownerOnly = (
    <p className="text-caption text-on-surface-muted">
      Billing is handled by the workspace owner. Ask them to set this up.
    </p>
  );
  const unavailableNote = (text: string) => <p className="text-caption text-on-surface-muted">{text}</p>;

  // Done for You footer.
  let dfyFooter: ReactNode = ownerOnly;
  if (openOrder) {
    dfyFooter = (
      <div className="space-y-2">
        <p className="text-caption text-on-surface-muted">
          You already have an order for this domain:{' '}
          <span className="font-semibold">{ORDER_STATUS_LABEL[openOrder.status as keyof typeof ORDER_STATUS_LABEL] ?? openOrder.status}</span>.
        </p>
        <Link href={`/dashboard/orders/${openOrder.id}`} className={getButtonClassName('secondary', 'sm', 'w-full')}>
          View your order
        </Link>
      </div>
    );
  } else if (isOwner) {
    if (!dfyAvailable) {
      dfyFooter = unavailableNote(
        pricingLoaded ? 'Done for You is not available yet.' : 'Ordering opens once prices load.',
      );
    } else if (readiness.kind === 'ready') {
      dfyFooter = (
        <Link
          href={`/dashboard/orders/new?domainId=${encodeURIComponent(readiness.domainId)}`}
          className={getButtonClassName(severity === 'serious' || severity === 'multiple' ? 'primary' : 'secondary', 'sm', 'w-full')}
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

  let isProtectedDomain = false;
  let protectStatusNote = '';
  let protectSubNote = '';
  let protectFooter: ReactNode = ownerOnly;
  if (entitlementsFailed) {
    protectFooter = (
      <div className="space-y-2">
        {unavailableNote('We could not load your plan status, so we cannot tell what is active.')}
        <Button size="sm" variant="secondary" className="w-full" onClick={() => void entitlementsQuery.refetch()}>
          Try again
        </Button>
      </div>
    );
  } else if (entitlements && hasProtect) {
    const sub = entitlements.subscription;
    protectSubNote =
      sub && sub.status !== 'ACTIVE' ? `Subscription status: ${SUBSCRIPTION_STATUS_LABEL[sub.status]}. ` : '';
    let status: string;
    if (!matchedDomain) {
      status = 'Save and verify this domain to protect it.';
    } else if (!matchedDomain.isVerified) {
      status = 'Verify this domain to protect it.';
    } else if (monitoring.isLoading) {
      status = 'Checking protection status…';
    } else if (monitoring.isError) {
      status = 'We could not check whether this domain is protected.';
    } else {
      const state = deriveProtectionState(entitlements, { isVerified: true, monitoring: monitoring.data });
      isProtectedDomain = state === 'PROTECTED';
      status =
        state === 'PROTECTED'
          ? `${report.domain} is protected and monitored.`
          : state === 'MANUAL_ONLY'
            ? `Protect is active for this workspace, but ${report.domain} is not one of its protected domains.`
            : `${report.domain}: ${PROTECTION_LABEL[state].toLowerCase()}.`;
    }
    protectStatusNote = status;
    protectFooter = (
      <div className="space-y-2">
        <p className="text-caption text-on-surface-muted">
          {protectSubNote}
          {status}
        </p>
        <Link href="/dashboard/protected-domains" className={getButtonClassName('secondary', 'sm', 'w-full')}>
          Manage protected domains
        </Link>
      </div>
    );
  } else if (isOwner) {
    if (!protectAvailable) {
      protectFooter = unavailableNote(
        pricingLoaded ? 'Protect is not available yet.' : 'Subscribing opens once prices load.',
      );
    } else if (readiness.kind === 'ready') {
      protectFooter = (
        <Link
          href={`/dashboard/protected-domains?domainId=${encodeURIComponent(readiness.domainId)}`}
          className={getButtonClassName('secondary', 'sm', 'w-full')}
        >
          Protect {report.domain}
        </Link>
      );
    } else {
      protectFooter = (
        <div className="space-y-2">
          <p className="text-caption text-on-surface-muted">
            {readiness.kind === 'unverified'
              ? 'Verify that you own this domain before protecting it.'
              : 'Save and verify this domain in your workspace before protecting it.'}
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

  const protectedBanner = isProtectedDomain ? (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-subtle px-4 py-3">
      <div className="flex items-start gap-2.5">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-on-pass-container" aria-hidden="true" />
        <div>
          <p className="text-body-sm font-semibold text-on-surface">Protect active</p>
          <p className="text-caption text-on-surface-muted">
            {protectSubNote}
            {protectStatusNote}
          </p>
        </div>
      </div>
      <Link href="/dashboard/protected-domains" className={getButtonClassName('secondary', 'sm')}>
        Manage protected domains
      </Link>
    </div>
  ) : null;

  const openOrderBanner = openOrder ? (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-subtle px-4 py-3">
      <div className="flex items-start gap-2.5">
        <ClipboardList className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <div>
          <p className="text-body-sm font-semibold text-on-surface">Done for You order</p>
          <p className="text-caption text-on-surface-muted">
            You already have an order for this domain:{' '}
            <span className="font-semibold">
              {ORDER_STATUS_LABEL[openOrder.status as keyof typeof ORDER_STATUS_LABEL] ?? openOrder.status}
            </span>
            .
          </p>
        </div>
      </div>
      <Link href={`/dashboard/orders/${openOrder.id}`} className={getButtonClassName('secondary', 'sm')}>
        View your order
      </Link>
    </div>
  ) : null;

  const protectCard = (
    <PlanOption
      tone="paid"
      icon={<ShieldCheck className="h-5 w-5" aria-hidden="true" />}
      name="Protect"
      price={protectPrice}
      priceNote="per protected domain, per month"
      points={protectPoints(pricing.protect.maxDomains)}
      footer={protectFooter}
    />
  );

  const failedHeader = (
    <>
      <h2 id="report-plans-title" className="text-h3 font-semibold text-on-surface">
        {`Your options for ${findingCount === 1 ? 'this finding' : `these ${findingCount} findings`}`}
      </h2>
      <p className="mt-1 text-body-sm text-on-surface-muted">
        You can fix everything yourself for free.{' '}
        {severity === 'multiple'
          ? 'Because several findings are serious, hands-on help may save you time.'
          : severity === 'serious'
            ? 'One finding is serious; hands-on help is available if you would rather not edit DNS.'
            : severity === 'minor'
              ? 'These are warnings only, so there is no urgency. Fixing them yourself is usually enough.'
              : 'Paid options add hands-on help or ongoing checks.'}
      </p>
      {topFixes.length > 0 && (
        <p className="mt-2 text-body-sm text-on-surface-subtle">Start with: {topFixes.join('; ')}.</p>
      )}
    </>
  );

  let body: ReactNode;
  if (condition === 'unassessed') {
    body = (
      <>
        <h2 id="report-plans-title" className="text-h3 font-semibold text-on-surface">
          We could not assess these checks
        </h2>
        <p className="mt-1 text-body-sm text-on-surface-muted">
          {summary.unassessed} check{summary.unassessed === 1 ? ' was' : 's were'} not assessed, so this report
          cannot confirm that your domain is healthy. Scan again in a few minutes; if it keeps happening, the
          domain&apos;s DNS may be unreachable.
        </p>
        <div className="mt-3">
          <Link
            href={matchedDomain ? `/dashboard/domains/${matchedDomain.id}` : '/dashboard/domains'}
            className={getButtonClassName('secondary', 'sm')}
          >
            {matchedDomain ? 'Open this domain to scan again' : 'Go to domains'}
          </Link>
        </div>
      </>
    );
  } else if (condition === 'clean') {
    body = (
      <>
        <h2 id="report-plans-title" className="text-h3 font-semibold text-on-surface">
          Keep this domain healthy
        </h2>
        <p className="mt-1 text-body-sm text-on-surface-muted">
          No checks failed or raised warnings.
          {summary.unassessed > 0
            ? ` ${summary.unassessed} check${summary.unassessed === 1 ? ' was' : 's were'} not assessed, so they are not counted as passed.`
            : ''}{' '}
          Protect re-checks on a schedule and alerts you if something changes. It is optional.
        </p>
        {pricingNote && !isProtectedDomain && (
          <p className="mt-2 text-caption text-on-surface-muted">{pricingNote}</p>
        )}
        {protectedBanner ? (
          <div className="mt-4">{protectedBanner}</div>
        ) : (
          <div className="mt-4 grid gap-4 lg:grid-cols-3">{protectCard}</div>
        )}
      </>
    );
  } else {
    const showDfyCard = severity !== 'minor';
    body = (
      <>
        {failedHeader}
        {summary.unassessed > 0 && (
          <p className="mt-2 text-caption text-on-surface-muted">
            {summary.unassessed} other check{summary.unassessed === 1 ? ' was' : 's were'} not assessed and
            {summary.unassessed === 1 ? ' is' : ' are'} not counted as passed.
          </p>
        )}
        {pricingNote && <p className="mt-2 text-caption text-on-surface-muted">{pricingNote}</p>}

        {actions.length > 0 && (
          <ul aria-label="Next step for each finding" className="mt-4 divide-y divide-outline-subtle rounded-lg border border-outline-subtle">
            {actions.map((a) => (
              <li key={a.checkType} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-body-sm">
                <span className="font-semibold text-on-surface">
                  {checkLabel(a.checkType)}{' '}
                  <span className="font-normal text-on-surface-muted">
                    {a.status === 'FAIL' ? 'failed' : 'warning'}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-3">
                  {a.wizardSupported ? (
                    <Link
                      href={wizardHref(report.scanId, a.checkType)}
                      className="text-primary underline-offset-2 hover:underline"
                    >
                      Fix it yourself in the Fix Wizard
                    </Link>
                  ) : (
                    <span className="text-on-surface-muted">See the recommended fix above</span>
                  )}
                  {a.offerDoneForYou && openOrder === null && isOwner && readiness.kind === 'ready' && dfyAvailable && (
                    <Link
                      href={`/dashboard/orders/new?domainId=${encodeURIComponent(readiness.domainId)}`}
                      className="text-primary underline-offset-2 hover:underline"
                    >
                      Or ask us to do it
                    </Link>
                  )}
                </span>
                {a.scopeNote && a.offerDoneForYou && (
                  <span className="w-full text-caption text-on-surface-muted">{a.scopeNote}</span>
                )}
              </li>
            ))}
          </ul>
        )}

        {(protectedBanner || openOrderBanner) && (
          <div className="mt-4 space-y-2.5">
            {protectedBanner}
            {openOrderBanner}
          </div>
        )}

        {isProtectedDomain && openOrder ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-subtle px-4 py-3">
            <div className="flex items-start gap-2.5">
              <Wrench className="mt-0.5 h-4 w-4 shrink-0 text-on-surface-subtle" aria-hidden="true" />
              <div>
                <p className="text-body-sm font-semibold text-on-surface">Fix it yourself</p>
                <p className="text-caption text-on-surface-muted">
                  Use the Fix Wizard for step-by-step DNS instructions and record generators.
                </p>
              </div>
            </div>
            <Link
              href={`/dashboard/fix-wizard/${encodeURIComponent(report.scanId)}`}
              className={getButtonClassName('primary', 'sm')}
            >
              Open the Fix Wizard
            </Link>
          </div>
        ) : (
          <div className="mt-4 grid gap-4 lg:grid-cols-3">
            {!isProtectedDomain && (
              <PlanOption
                tone="free"
                icon={<Wrench className="h-5 w-5" aria-hidden="true" />}
                name="Free Check: fix it yourself"
                price={formatMoney(0)}
                priceNote="always free"
                points={freePoints(entitlements?.maxSavedDomains)}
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
            {isProtectedDomain && (
              <PlanOption
                tone="free"
                icon={<Wrench className="h-5 w-5" aria-hidden="true" />}
                name="Fix it yourself"
                price={formatMoney(0)}
                priceNote="included"
                points={freePoints(entitlements?.maxSavedDomains)}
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
            {showDfyCard && !openOrder && (
              <PlanOption
                tone={severity === 'serious' || severity === 'multiple' ? 'recommended' : 'paid'}
                badge={severity === 'serious' || severity === 'multiple' ? 'Worth considering' : undefined}
                icon={<ClipboardList className="h-5 w-5" aria-hidden="true" />}
                name="Done for You"
                price={dfyPrice}
                priceNote="one-time, per domain"
                points={DONE_FOR_YOU_POINTS}
                footer={dfyFooter}
              />
            )}
            {!isProtectedDomain && protectCard}
          </div>
        )}
        {!showDfyCard && !openOrder && (
          <div className="mt-4 rounded-lg border border-outline-subtle p-3 text-body-sm text-on-surface-muted">
            <p>
              Prefer not to edit DNS yourself? Done for You ({dfyPrice} one-time, per domain) is available. It
              covers only the fixes we agree with you, and some depend on your registrar or email provider.
            </p>
            <div className="mt-2 max-w-xs">{dfyFooter}</div>
          </div>
        )}
      </>
    );
  }

  return (
    <Card aria-labelledby="report-plans-title" className="print:hidden">
      {entitlementsFailed && (
        <Alert variant="warning" title="Plan status unavailable" className="mb-4">
          We could not load your workspace plan, so some options below may not reflect what is active. Free
          fixes still work.
        </Alert>
      )}
      {body}
    </Card>
  );
}
