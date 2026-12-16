import type { WorkspaceRole } from './use-active-workspace';

/**
 * Who may see a sidebar entry. Mirrors what the backend enforces:
 * - 'any':   every workspace role (read-only pages stay visible to VIEWER;
 *            their write actions are hidden inside the page and refused by the API).
 * - 'admin': OWNER/ADMIN only (the API requires admin rights for these pages).
 */
export type NavAccess = 'any' | 'admin';

/** An unknown role (still loading) fails closed for restricted entries. */
export function canSeeNavItem(
  access: NavAccess,
  role: WorkspaceRole | null,
): boolean {
  if (access === 'any') return true;
  return role === 'OWNER' || role === 'ADMIN';
}

// ---------------------------------------------------------------------------------------------
// State-aware navigation. Pure functions: backend entitlements are the only source of truth and
// this only decides what to *show*. Hiding a link is never a security boundary.
// ---------------------------------------------------------------------------------------------

export type NavAvailability = 'visible' | 'locked' | 'hidden';

export interface NavRule {
  access: NavAccess;
  /** Entitlement flag that must be true for the entry to be unlocked. */
  feature?: 'scheduledMonitoring' | 'continuousDmarc';
  /** Hide until the workspace has at least one saved domain. */
  needsDomains?: boolean;
  /**
   * 'protect': only for workspaces the backend confirms are on Protect (hidden while unknown).
   * 'upgrade': the upgrade entry, shown only while the backend confirms the Free tier.
   */
  plan?: 'protect' | 'upgrade';
  /** Hide until alerts are part of the plan or the workspace already has unread alerts. */
  needsAlertActivity?: boolean;
}

export interface NavContext {
  role: WorkspaceRole | null;
  /** undefined while loading or when the request failed. */
  entitlements:
    | {
        tier: 'FREE' | 'PROTECT';
        scheduledMonitoring: boolean;
        continuousDmarc: boolean;
        automatedAlerts?: boolean;
        subscription: {
          status: string;
          inGracePeriod: boolean;
        } | null;
      }
    | undefined;
  /** undefined while loading or when the request failed. */
  domainCount: number | undefined;
  /** Unread alert count, when known. */
  unreadAlerts?: number;
}

export function resolveNavAvailability(rule: NavRule, ctx: NavContext): NavAvailability {
  if (!canSeeNavItem(rule.access, ctx.role)) return 'hidden';
  // Unknown counts fail closed: do not advertise domain-dependent tools before we know.
  if (rule.needsDomains && !ctx.domainCount) return 'hidden';
  if (rule.plan === 'protect' && ctx.entitlements?.tier !== 'PROTECT') return 'hidden';
  if (rule.plan === 'upgrade' && ctx.entitlements?.tier !== 'FREE') return 'hidden';
  if (
    rule.needsAlertActivity &&
    !ctx.entitlements?.automatedAlerts &&
    !(ctx.unreadAlerts && ctx.unreadAlerts > 0)
  ) {
    return 'hidden';
  }
  if (rule.feature && ctx.entitlements && !ctx.entitlements[rule.feature]) return 'locked';
  return 'visible';
}

/** Short status for the billing entry, derived only from the backend-confirmed subscription. */
export function billingNavStatus(ctx: Pick<NavContext, 'entitlements'>): string | null {
  const sub = ctx.entitlements?.subscription;
  if (!sub) return null;
  if (sub.inGracePeriod || sub.status === 'PAST_DUE' || sub.status === 'UNPAID') return 'Payment due';
  if (sub.status === 'INCOMPLETE') return 'Pending';
  return null;
}
