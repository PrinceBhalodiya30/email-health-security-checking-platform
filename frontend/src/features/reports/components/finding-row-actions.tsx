'use client';

import Link from 'next/link';
import { usePricing } from '@/features/billing/api/pricing.api';
import { useDomainPlanState } from '../use-domain-plan-state';
import { findingActions } from '../utils/plan-panel';
import { wizardHref } from '../utils/wizard-link';
import type { PublicScanReportResponse } from '@/types/public-scan';

/**
 * Next steps shown under one recommended fix in the signed-in report: the free route first (the
 * matching Fix Wizard step), and Done for You only for a failed, critical or high finding the wizard
 * supports, with its scope qualified. Renders nothing for signed-out views (the caller omits it).
 */
export function FindingRowActions({
  report,
  checkType,
}: Readonly<{ report: PublicScanReportResponse; checkType: string }>) {
  const { isOwner, readiness, openOrder } = useDomainPlanState(report.domain);
  const { pricing, loaded } = usePricing();
  const action = findingActions(report.checks, report.recommendations).find((a) => a.checkType === checkType);
  if (!action) return null;

  const canOrder =
    action.offerDoneForYou &&
    isOwner &&
    openOrder === null &&
    readiness.kind === 'ready' &&
    loaded &&
    pricing.doneForYou.available !== false;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-body-sm print:hidden" data-testid={`finding-actions-${checkType}`}>
      {action.wizardSupported && (
        <Link href={wizardHref(report.scanId, checkType)} className="font-semibold text-primary underline-offset-2 hover:underline">
          Fix this yourself, step by step
        </Link>
      )}
      {canOrder && readiness.kind === 'ready' && (
        <Link
          href={`/dashboard/orders/new?domainId=${encodeURIComponent(readiness.domainId)}`}
          className="text-primary underline-offset-2 hover:underline"
        >
          Or have us do it (Done for You)
        </Link>
      )}
      {openOrder && action.offerDoneForYou && (
        <Link href={`/dashboard/orders/${openOrder.id}`} className="text-on-surface-muted underline-offset-2 hover:underline">
          You have a Done for You order for this domain
        </Link>
      )}
      {action.offerDoneForYou && action.scopeNote && <span className="w-full text-caption text-on-surface-muted">{action.scopeNote}</span>}
    </div>
  );
}
