/**
 * Pure entitlement rules (no NestJS, no Prisma). The single place that turns plan
 * data + subscription state into what a workspace may do.
 *
 * Business decisions (documented, configurable where noted):
 * - Free: manual scans, reports, fixes, manual DMARC upload. No recurring work.
 * - Protect: recurring monitoring, continuous DMARC, lookalike monitoring, automated alerts.
 * - past_due keeps recurring access only inside a grace window (BILLING_PAYMENT_GRACE_DAYS)
 *   measured from past_due_since: when the subscription first entered PAST_DUE (the failed renewal).
 *   current_period_end is NOT the anchor: Stripe advances it to the next cycle when a renewal
 *   fails, which would stretch a 7-day grace to roughly 37 days. current_period_end is only the
 *   fallback for legacy rows where past_due_since was never recorded.
 * - Missing/unknown data fails CLOSED for paid features and OPEN for reading history.
 */

/** Fallback only when the FREE plan row is missing; the approved value is plans.max_domains. */
export const DEFAULT_MAX_SAVED_DOMAINS = 25;
export const DEFAULT_PAYMENT_GRACE_DAYS = 7;

export type SubscriptionStatus =
  | 'INCOMPLETE'
  | 'INCOMPLETE_EXPIRED'
  | 'TRIALING'
  | 'ACTIVE'
  | 'PAST_DUE'
  | 'UNPAID'
  | 'PAUSED'
  | 'CANCELED';

export type PlanFeatureFlag =
  'scheduledMonitoring' | 'continuousDmarc' | 'lookalikeMonitoring' | 'alerts';

export interface PlanDefinition {
  code: string;
  maxDomains: number | null;
  features: Record<string, unknown>;
}

export interface SubscriptionSnapshot {
  id: string;
  status: SubscriptionStatus;
  quantity: number;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: Date | null;
  /** First transition into PAST_DUE (null when not past due or unknown on legacy rows). */
  pastDueSince?: Date | null;
}

export type RecurringAccessReason =
  | 'NO_SUBSCRIPTION'
  | 'ACTIVE'
  | 'TRIALING'
  | 'PAST_DUE_IN_GRACE'
  | 'PAST_DUE_GRACE_EXPIRED'
  | 'PERIOD_LAPSED'
  | 'STATE_NOT_ENTITLED';

export interface RecurringAccess {
  active: boolean;
  inGracePeriod: boolean;
  reason: RecurringAccessReason;
  /** When recurring access ends / ended (grace end for past_due), if known. */
  accessEndsAt: Date | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function evaluateRecurringAccess(
  subscription: SubscriptionSnapshot | null,
  now: Date,
  graceDays: number,
): RecurringAccess {
  if (!subscription) {
    return {
      active: false,
      inGracePeriod: false,
      reason: 'NO_SUBSCRIPTION',
      accessEndsAt: null,
    };
  }
  const graceMs = Math.max(0, graceDays) * DAY_MS;
  const end = subscription.currentPeriodEnd;

  switch (subscription.status) {
    case 'ACTIVE':
    case 'TRIALING': {
      // Safety net for a missed provider webhook: a paid period that ended long ago
      // does not keep recurring access forever.
      if (end && now.getTime() > end.getTime() + graceMs) {
        return {
          active: false,
          inGracePeriod: false,
          reason: 'PERIOD_LAPSED',
          accessEndsAt: new Date(end.getTime() + graceMs),
        };
      }
      return {
        active: true,
        inGracePeriod: false,
        reason: subscription.status === 'ACTIVE' ? 'ACTIVE' : 'TRIALING',
        accessEndsAt: end,
      };
    }
    case 'PAST_DUE': {
      // Grace runs from when the payment first failed. Legacy rows without it fall back to
      // current_period_end; no anchor at all => fail closed.
      const anchor = subscription.pastDueSince ?? end;
      if (!anchor) {
        return {
          active: false,
          inGracePeriod: false,
          reason: 'PAST_DUE_GRACE_EXPIRED',
          accessEndsAt: null,
        };
      }
      const graceEnd = new Date(anchor.getTime() + graceMs);
      const inGrace = now.getTime() <= graceEnd.getTime();
      return {
        active: inGrace,
        inGracePeriod: inGrace,
        reason: inGrace ? 'PAST_DUE_IN_GRACE' : 'PAST_DUE_GRACE_EXPIRED',
        accessEndsAt: graceEnd,
      };
    }
    default:
      // INCOMPLETE, INCOMPLETE_EXPIRED, UNPAID, PAUSED, CANCELED
      return {
        active: false,
        inGracePeriod: false,
        reason: 'STATE_NOT_ENTITLED',
        accessEndsAt: subscription.canceledAt,
      };
  }
}

export interface WorkspaceEntitlements {
  workspaceId: string;
  tier: 'FREE' | 'PROTECT';
  maxSavedDomains: number;
  /** Always true: manual scans are part of Free and are never removed. */
  manualScans: true;
  /** Always true: history, scans, reports and DMARC data stay readable after entitlement ends. */
  reportsAndHistory: true;
  scheduledMonitoring: boolean;
  continuousDmarc: boolean;
  lookalikeMonitoring: boolean;
  automatedAlerts: boolean;
  /** Protected-domain quantity purchased (0 when there is no recurring entitlement). */
  protectedDomainQuantity: number;
  subscription: {
    id: string;
    status: SubscriptionStatus;
    quantity: number;
    currentPeriodEnd: Date | null;
    cancelAtPeriodEnd: boolean;
    pastDueSince: Date | null;
    inGracePeriod: boolean;
    accessEndsAt: Date | null;
    reason: RecurringAccessReason;
  } | null;
}

export interface ComputeInput {
  workspaceId: string;
  freePlan: PlanDefinition | null;
  /** Plan of the workspace's current subscription, if any. */
  subscriptionPlan: PlanDefinition | null;
  subscription: SubscriptionSnapshot | null;
  now: Date;
  graceDays: number;
}

function flag(plan: PlanDefinition | null, name: PlanFeatureFlag): boolean {
  return plan?.features?.[name] === true;
}

export function computeWorkspaceEntitlements(
  input: ComputeInput,
): WorkspaceEntitlements {
  const access = evaluateRecurringAccess(
    input.subscription,
    input.now,
    input.graceDays,
  );
  const recurring = access.active && input.subscriptionPlan !== null;
  const plan = recurring ? input.subscriptionPlan : null;

  const limits = [
    input.freePlan?.maxDomains,
    recurring ? input.subscriptionPlan?.maxDomains : undefined,
  ].filter((v): v is number => typeof v === 'number' && v >= 1);
  const maxSavedDomains = limits.length
    ? Math.min(...limits)
    : DEFAULT_MAX_SAVED_DOMAINS;

  return {
    workspaceId: input.workspaceId,
    tier: recurring ? 'PROTECT' : 'FREE',
    maxSavedDomains,
    manualScans: true,
    reportsAndHistory: true,
    scheduledMonitoring: flag(plan, 'scheduledMonitoring'),
    continuousDmarc: flag(plan, 'continuousDmarc'),
    lookalikeMonitoring: flag(plan, 'lookalikeMonitoring'),
    automatedAlerts: flag(plan, 'alerts'),
    protectedDomainQuantity:
      recurring && input.subscription ? input.subscription.quantity : 0,
    subscription: input.subscription
      ? {
          id: input.subscription.id,
          status: input.subscription.status,
          quantity: input.subscription.quantity,
          currentPeriodEnd: input.subscription.currentPeriodEnd,
          cancelAtPeriodEnd: input.subscription.cancelAtPeriodEnd,
          pastDueSince: input.subscription.pastDueSince ?? null,
          inGracePeriod: access.inGracePeriod,
          accessEndsAt: access.accessEndsAt,
          reason: access.reason,
        }
      : null,
  };
}

/**
 * Alert types that are PROTECT-only (security/monitoring findings). Operational alerts
 * (verification lost, Cloudflare/hosted-DNS connection and fix workflow) stay available on Free.
 */
export const PROTECT_ONLY_ALERT_TYPES: ReadonlySet<string> = new Set([
  'SCORE_DROPPED',
  'SENDER_FAILING',
  'DELIVERY_FAILURE',
  'SPOOFING_ATTEMPT',
  'LOOKALIKE_DOMAIN',
  'BLOCKLISTED',
  'DOMAIN_EXPIRING',
  'DNS_RECORD_CHANGED',
  'DMARC_POLICY_CHANGED',
  'FORGOTTEN_SERVICE',
  'RECOVERED',
  'DMARC_READY_TO_ENFORCE',
]);

export function isProtectOnlyAlertType(type: string): boolean {
  return PROTECT_ONLY_ALERT_TYPES.has(type);
}
