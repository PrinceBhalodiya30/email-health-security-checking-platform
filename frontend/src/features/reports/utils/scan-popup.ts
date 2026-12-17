import type { PublicScanReportResponse } from '@/types/public-scan';
import {
  findingSeverity,
  reportCondition,
  summariseChecks,
  topRecommendationTitles,
  type DomainOrderReadiness,
  type FindingSeverity,
  type OrderLike,
} from './plan-panel';
import { wizardHref } from './wizard-link';

/**
 * Result-aware state of the scan-complete popup. Derived only from the real report:
 * - error: the scan failed, so there is no valid report to act on.
 * - unassessed: nothing failed or warned, but nothing was confirmed healthy either (all checks
 *   NOT_ASSESSED/SKIPPED). Never described as secure.
 * - attention: at least one failed check.
 * - warnings: warnings only.
 * - healthy: something passed and nothing needs attention.
 */
export type PopupKind = 'error' | 'unassessed' | 'attention' | 'warnings' | 'healthy';

export interface PopupModel {
  kind: PopupKind;
  heading: string;
  description: string;
  failed: number;
  warnings: number;
  unassessed: number;
  severity: FindingSeverity;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function derivePopupModel(report: PublicScanReportResponse): PopupModel {
  const summary = summariseChecks(report.checks);
  const severity = findingSeverity(summary, report.recommendations);
  const base = { failed: summary.failed, warnings: summary.warnings, unassessed: summary.unassessed, severity };
  const notAssessedNote =
    summary.unassessed > 0
      ? ` ${plural(summary.unassessed, 'check was', 'checks were')} not assessed and ${summary.unassessed === 1 ? 'is' : 'are'} not counted as passed.`
      : '';

  if (report.status === 'FAILED') {
    return {
      ...base,
      kind: 'error',
      heading: "We couldn't complete this scan",
      description: 'The scan did not finish, so there is no report to act on yet. Please try again.',
    };
  }

  const condition = reportCondition(summary);
  if (condition === 'unassessed') {
    return {
      ...base,
      kind: 'unassessed',
      heading: 'Some security checks could not be completed',
      description: `${plural(summary.unassessed, 'check', 'checks')} could not be assessed, so this report cannot confirm your domain is healthy. Scan again in a few minutes.`,
    };
  }

  if (condition === 'clean') {
    return {
      ...base,
      kind: 'healthy',
      heading: 'Your domain looks healthy!',
      description: `No failed checks or warnings in this scan. This reflects the current scan only; records can change later.${notAssessedNote}`,
    };
  }

  const first = topRecommendationTitles(report.recommendations, 1)[0];
  if (summary.failed > 0) {
    const warnTail = summary.warnings > 0 ? ` and ${plural(summary.warnings, 'warning', 'warnings')}` : '';
    return {
      ...base,
      kind: 'attention',
      heading: 'Your domain needs attention',
      description: `${plural(summary.failed, 'check', 'checks')} failed${warnTail}.${first ? ` Start with: ${first}.` : ''}${notAssessedNote}`,
    };
  }
  return {
    ...base,
    kind: 'warnings',
    heading: 'A few things could be improved',
    description: `${plural(summary.warnings, 'warning', 'warnings')} found. There is no urgency, and you can fix these yourself for free.${notAssessedNote}`,
  };
}

/** A button or a plain status line in the popup. `href` and `onClick` are mutually exclusive; neither means text only. */
export interface PopupAction {
  key: 'free' | 'dfy' | 'protect' | 'rescan' | 'save';
  label: string;
  detail?: string;
  href?: string;
}

export interface PopupActions {
  primary: PopupAction | null;
  secondary: PopupAction[];
  /** One-line guidance, e.g. billing belongs to the workspace owner. */
  note: string | null;
}

export type ProtectStatus = 'PROTECTED' | 'NOT_PROTECTED' | 'UNKNOWN';

export interface ActionContext {
  report: PublicScanReportResponse;
  model: PopupModel;
  isOwner: boolean;
  readiness: DomainOrderReadiness;
  openOrder: OrderLike | null;
  /** Entitlements loaded and the workspace has an active Protect tier. */
  hasProtect: boolean;
  /** False when entitlements could not be loaded; nothing about Protect is then claimed or offered. */
  entitlementsKnown: boolean;
  protectStatus: ProtectStatus;
  dfyAvailable: boolean;
  protectAvailable: boolean;
  dfyPrice: string;
  protectPrice: string;
}

function verifyHref(readiness: DomainOrderReadiness): string {
  return readiness.kind === 'unverified' ? `/dashboard/domains/${readiness.domainId}` : '/dashboard/domains';
}

function rescanHref(readiness: DomainOrderReadiness): string {
  return readiness.kind === 'not-saved' ? '/dashboard/domains' : `/dashboard/domains/${readiness.domainId}`;
}

const OWNER_NOTE = 'Billing is handled by the workspace owner. Ask them to set this up.';

/** Signed-in actions. Every link carries the scanned domain/scan; purchasing stays OWNER-only. */
export function buildSignedInActions(ctx: ActionContext): PopupActions {
  const { report, model, isOwner, readiness, openOrder } = ctx;
  const { kind } = model;

  if (kind === 'error' || kind === 'unassessed') {
    return {
      primary: { key: 'rescan', label: kind === 'error' ? 'Try again' : 'Scan again', href: rescanHref(readiness) },
      secondary: [],
      note: null,
    };
  }

  const secondary: PopupAction[] = [];
  let needsOwner = false;

  // Done for You: never for a healthy report; for warnings only as a quiet option when it can be ordered.
  if (kind !== 'healthy') {
    if (openOrder) {
      secondary.push({
        key: 'dfy',
        label: 'View your Done for You order',
        href: `/dashboard/orders/${openOrder.id}`,
      });
    } else if (ctx.dfyAvailable) {
      const wanted = kind === 'attention' && model.severity !== 'minor';
      if (!isOwner) {
        needsOwner = wanted;
      } else if (readiness.kind === 'ready') {
        if (wanted || kind === 'warnings') {
          secondary.push({
            key: 'dfy',
            label: 'Done for You',
            detail: `${ctx.dfyPrice} one-time per domain`,
            href: `/dashboard/orders/new?domainId=${encodeURIComponent(readiness.domainId)}`,
          });
        }
      } else if (wanted) {
        secondary.push({
          key: 'dfy',
          label: readiness.kind === 'unverified' ? 'Verify to order Done for You' : 'Save this domain to order Done for You',
          href: verifyHref(readiness),
        });
      }
    }
  }

  // Protect: show the real state when the workspace already has it.
  let protect: PopupAction | null = null;
  if (ctx.entitlementsKnown) {
    if (ctx.hasProtect) {
      if (ctx.protectStatus === 'PROTECTED') {
        protect = { key: 'protect', label: `${report.domain} is protected and monitored` };
      } else if (readiness.kind === 'ready') {
        protect = {
          key: 'protect',
          label: 'Add this domain to Protect',
          href: `/dashboard/protected-domains?domainId=${encodeURIComponent(readiness.domainId)}`,
        };
      } else {
        protect = { key: 'protect', label: 'Verify to add to Protect', href: verifyHref(readiness) };
      }
    } else if (ctx.protectAvailable) {
      if (!isOwner) {
        needsOwner = true;
      } else if (readiness.kind === 'ready') {
        protect = {
          key: 'protect',
          label: 'Protect',
          detail: `${ctx.protectPrice} per protected domain/month`,
          href: `/dashboard/protected-domains?domainId=${encodeURIComponent(readiness.domainId)}`,
        };
      } else {
        protect = {
          key: 'protect',
          label: readiness.kind === 'unverified' ? 'Verify to use Protect' : 'Save this domain to use Protect',
          href: verifyHref(readiness),
        };
      }
    }
  }

  if (kind === 'healthy') {
    // Protect is the only suggestion; a status line (already protected) is not a button.
    return {
      primary: protect?.href ? protect : null,
      secondary: protect && !protect.href ? [protect] : [],
      note: needsOwner ? OWNER_NOTE : null,
    };
  }

  if (protect) secondary.push(protect);
  return {
    primary: { key: 'free', label: 'Fix it yourself: open the Fix Wizard', detail: 'Free', href: wizardHref(report.scanId) },
    secondary,
    note: needsOwner ? OWNER_NOTE : null,
  };
}

/** Signed-out actions: the only account action is the caller's save/claim handler. */
export function buildSignedOutActions(model: PopupModel, dfyPrice: string, protectPrice: string): PopupActions {
  if (model.kind === 'error' || model.kind === 'unassessed') {
    return {
      primary: { key: 'rescan', label: model.kind === 'error' ? 'Try again' : 'Scan again', href: '/' },
      secondary: [],
      note: null,
    };
  }
  if (model.kind === 'healthy') {
    return {
      primary: { key: 'save', label: 'Save with an account', detail: 'Free' },
      secondary: [{ key: 'protect', label: 'Protect', detail: `${protectPrice} per protected domain/month, optional` }],
      note: null,
    };
  }
  const secondary: PopupAction[] = [];
  if (model.kind === 'attention' && model.severity !== 'minor') {
    secondary.push({ key: 'dfy', label: 'Done for You', detail: `${dfyPrice} one-time per domain` });
  }
  secondary.push({ key: 'protect', label: 'Protect', detail: `${protectPrice} per protected domain/month` });
  return {
    primary: { key: 'save', label: 'Save & fix it yourself', detail: 'Free' },
    secondary,
    note: 'Create a free account to open the Fix Wizard. You confirm any price before paying.',
  };
}
