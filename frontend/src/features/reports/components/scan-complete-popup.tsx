'use client';

import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, CircleHelp, ShieldCheck, TriangleAlert, X, XCircle } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, type ReactNode } from 'react';
import { Button, getButtonClassName } from '@/components/ui/button';
import { usePricing } from '@/features/billing/api/pricing.api';
import { deriveProtectionState } from '@/features/billing/billing-state';
import { formatMoney } from '@/features/billing/money';
import { useEntitlements } from '@/features/billing/use-billing';
import { apiRequest } from '@/lib/api/client';
import { cn } from '@/lib/utils/cn';
import type { PublicScanReportResponse } from '@/types/public-scan';
import { useDomainPlanState } from '../use-domain-plan-state';
import { useScanPopupVisibility } from '../use-scan-popup-visibility';
import {
  buildSignedInActions,
  buildSignedOutActions,
  derivePopupModel,
  type PopupAction,
  type PopupActions,
  type PopupKind,
  type PopupModel,
  type ProtectStatus,
} from '../utils/scan-popup';

const KIND_STYLE: Record<PopupKind, { icon: typeof AlertTriangle; tone: string }> = {
  attention: { icon: AlertTriangle, tone: 'bg-error-container text-on-error-container' },
  warnings: { icon: TriangleAlert, tone: 'bg-warn-container text-on-warn-container' },
  healthy: { icon: ShieldCheck, tone: 'bg-pass-container text-on-pass-container' },
  unassessed: { icon: CircleHelp, tone: 'bg-surface-muted text-on-surface-muted' },
  error: { icon: XCircle, tone: 'bg-error-container text-on-error-container' },
};

/** Presentational shell: layout, animation, semantics, dismissal. No data fetching. */
export function ScanPopupShell({
  model,
  actions,
  open,
  shown,
  onDismiss,
  onSave,
  busy = false,
  liftOnMobile = false,
}: Readonly<{
  model: PopupModel;
  actions: PopupActions;
  open: boolean;
  shown: boolean;
  onDismiss: () => void;
  /** Handler for the signed-out "save" action. */
  onSave?: () => void;
  /** Plan details are still loading; the actions appear once they are known. */
  busy?: boolean;
  /** Keep clear of a sticky mobile bar (the signed-out report has one). */
  liftOnMobile?: boolean;
}>) {
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onDismiss]);

  if (!open) return null;
  const { icon: Icon, tone } = KIND_STYLE[model.kind];

  const renderPrimary = (a: PopupAction) => {
    const cls = getButtonClassName('primary', 'sm', 'w-full sm:w-auto');
    const content = (
      <>
        <span>{a.label}</span>
        {a.detail && <span className="font-normal opacity-90">· {a.detail}</span>}
      </>
    );
    if (a.href) {
      return (
        <Link href={a.href} className={cls} data-testid={`popup-action-${a.key}`}>
          {content}
        </Link>
      );
    }
    return (
      <Button size="sm" className="w-full sm:w-auto" onClick={onSave} data-testid={`popup-action-${a.key}`}>
        {content}
      </Button>
    );
  };

  const renderSecondary = (a: PopupAction) => {
    const text = (
      <>
        <span className="font-semibold">{a.label}</span>
        {a.detail && <span className="text-on-surface-muted"> · {a.detail}</span>}
      </>
    );
    return (
      <li key={a.key} data-testid={`popup-secondary-${a.key}`} className="text-body-sm">
        {a.href ? (
          <Link href={a.href} className="text-primary underline-offset-2 hover:underline">
            {text}
          </Link>
        ) : (
          <span className="inline-flex items-center gap-1 text-on-surface">
            {a.key === 'protect' && !a.detail ? <CheckCircle2 className="h-4 w-4 text-pass" aria-hidden="true" /> : null}
            {text}
          </span>
        )}
      </li>
    );
  };

  return (
    <div
      className={cn(
        'pointer-events-none fixed inset-x-0 z-40 flex justify-center px-3 print:hidden',
        liftOnMobile ? 'bottom-20 sm:bottom-4' : 'bottom-3 sm:bottom-4',
      )}
    >
      <div
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        aria-describedby={descId}
        aria-busy={busy || undefined}
        data-testid="scan-complete-popup"
        data-popup-kind={model.kind}
        className={cn(
          'pointer-events-auto relative w-full max-w-[600px] rounded-2xl border border-outline-subtle bg-surface p-4 shadow-2xl',
          'transition-all duration-300 ease-out motion-reduce:transition-opacity',
          shown ? 'translate-y-0 opacity-100' : 'translate-y-8 opacity-0 motion-reduce:translate-y-0',
        )}
      >
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="absolute right-2 top-2 inline-flex h-8 w-8 items-center justify-center rounded-lg text-on-surface-muted hover:bg-surface-muted hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary pointer-coarse:h-11 pointer-coarse:w-11"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
        <div className="flex gap-3 pr-8">
          <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-full', tone)}>
            <Icon className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 id={titleId} className="text-body font-semibold text-on-surface">
              {model.heading}
            </h2>
            <p id={descId} className="mt-0.5 text-body-sm text-on-surface-muted">
              {model.description}
            </p>
          </div>
        </div>
        {(actions.primary || actions.secondary.length > 0 || actions.note) && (
          <div className="mt-3 space-y-2">
            {actions.primary && <div className="flex">{renderPrimary(actions.primary)}</div>}
            {actions.secondary.length > 0 && (
              <ul aria-label="Other options" className="flex flex-wrap gap-x-4 gap-y-1">
                {actions.secondary.map(renderSecondary)}
              </ul>
            )}
            {actions.note && <p className="text-caption text-on-surface-muted">{actions.note}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

function usePriceLabels() {
  const { pricing, loaded, isError } = usePricing();
  const label = (minor: number) => (loaded ? formatMoney(minor) : isError ? 'Price unavailable' : '…');
  return {
    pricing,
    loaded,
    dfyPrice: label(pricing.doneForYou.amountMinor),
    protectPrice: label(pricing.protect.unitAmountMinor),
  };
}

/** Signed-in popup: real entitlements, roles, open orders and protection status for the scanned domain. */
export function ScanCompletePopup({
  report,
  controls,
}: Readonly<{
  report: PublicScanReportResponse;
  controls: ReturnType<typeof useScanPopupVisibility>;
}>) {
  const { workspaceId, isOwner, readiness, domainsLoading, matchedDomain, openOrder } = useDomainPlanState(report.domain);
  const { pricing, loaded, dfyPrice, protectPrice } = usePriceLabels();
  const entitlementsQuery = useEntitlements(workspaceId);
  const entitlements = entitlementsQuery.data;
  const hasProtect = entitlements?.tier === 'PROTECT';

  const monitoring = useQuery({
    queryKey: ['protection-monitoring', workspaceId, matchedDomain?.id],
    queryFn: () => apiRequest<{ enabled: boolean; active: boolean }>(`/domains/${matchedDomain?.id}/monitoring`),
    enabled: Boolean(workspaceId && matchedDomain?.isVerified && hasProtect),
    staleTime: 15_000,
  });

  const model = derivePopupModel(report);
  let protectStatus: ProtectStatus = 'UNKNOWN';
  if (entitlements && hasProtect && matchedDomain?.isVerified && monitoring.data) {
    protectStatus =
      deriveProtectionState(entitlements, { isVerified: true, monitoring: monitoring.data }) === 'PROTECTED'
        ? 'PROTECTED'
        : 'NOT_PROTECTED';
  } else if (entitlements && !hasProtect) {
    protectStatus = 'NOT_PROTECTED';
  }

  // While the workspace or its plan is still loading, hold back rather than flash wrong options.
  const waiting = !workspaceId || domainsLoading || entitlementsQuery.isLoading || (hasProtect && matchedDomain?.isVerified && monitoring.isLoading);
  const actions = waiting
    ? { primary: null, secondary: [], note: null }
    : buildSignedInActions({
        report,
        model,
        isOwner,
        readiness,
        openOrder,
        hasProtect,
        entitlementsKnown: Boolean(entitlements),
        protectStatus,
        dfyAvailable: loaded && pricing.doneForYou.available !== false,
        protectAvailable: loaded && pricing.protect.available !== false,
        dfyPrice,
        protectPrice,
      });

  return <ScanPopupShell model={model} actions={actions} open={controls.open} shown={controls.shown} busy={waiting} onDismiss={controls.dismiss} />;
}

/** Signed-out popup: describes the plans with live prices and routes every account action through `onSave`. */
export function PublicScanCompletePopup({
  report,
  controls,
  onSave,
}: Readonly<{
  report: PublicScanReportResponse;
  controls: ReturnType<typeof useScanPopupVisibility>;
  onSave: () => void;
}>) {
  const { dfyPrice, protectPrice } = usePriceLabels();
  const model = derivePopupModel(report);
  const actions = buildSignedOutActions(model, dfyPrice, protectPrice);
  return (
    <ScanPopupShell
      model={model}
      actions={actions}
      open={controls.open}
      shown={controls.shown}
      onDismiss={controls.dismiss}
      onSave={onSave}
      liftOnMobile
    />
  );
}

/** Small button for the report header that brings the popup back after it was dismissed. */
export function ReopenNextStepsButton({
  controls,
}: Readonly<{ controls: ReturnType<typeof useScanPopupVisibility> }>): ReactNode {
  if (controls.open) return null;
  return (
    <Button variant="secondary" size="sm" onClick={controls.reopen} data-testid="reopen-next-steps">
      <ShieldCheck className="h-4 w-4" aria-hidden="true" />
      <span>Next steps</span>
    </Button>
  );
}
