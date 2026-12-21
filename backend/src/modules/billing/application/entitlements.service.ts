import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import {
  computeWorkspaceEntitlements,
  DEFAULT_PAYMENT_GRACE_DAYS,
  PlanDefinition,
  SubscriptionSnapshot,
  SubscriptionStatus,
  WorkspaceEntitlements,
} from '../domain/entitlements';

export type EntitlementDenialCode =
  | 'PROTECT_REQUIRED'
  | 'PAYMENT_GRACE_EXPIRED'
  | 'DOMAIN_LIMIT_REACHED'
  | 'NO_PROTECTED_CAPACITY'
  | 'DOMAIN_NOT_ELIGIBLE';

export interface EntitlementDecision {
  allowed: boolean;
  code?: EntitlementDenialCode;
  reason?: string;
  /** Subscription that covers the action, when one applies. */
  subscriptionId?: string;
}

/** Recurring (paid) capabilities that can be checked in bulk by workers. */
export type RecurringFeature =
  | 'scheduledMonitoring'
  | 'continuousDmarc'
  | 'lookalikeMonitoring'
  | 'automatedAlerts';

const LIVE_STATUSES: SubscriptionStatus[] = [
  'TRIALING',
  'ACTIVE',
  'PAST_DUE',
  'UNPAID',
  'PAUSED',
];

const PROTECT_REQUIRED_MESSAGE =
  'This feature is part of Sendora Protect. Upgrade this workspace to use it.';

/**
 * Single source of truth for what a workspace may do. Reads the approved plan rows and the
 * workspace's subscription state from PostgreSQL; never trusts plan values sent by a client.
 */
@Injectable()
export class EntitlementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaceAccess: WorkspaceAccessService,
    private readonly config: ConfigService,
  ) {}

  private graceDays(): number {
    const value = Number(
      this.config.get<number>(
        'BILLING_PAYMENT_GRACE_DAYS',
        DEFAULT_PAYMENT_GRACE_DAYS,
      ),
    );
    return Number.isFinite(value) && value >= 0
      ? value
      : DEFAULT_PAYMENT_GRACE_DAYS;
  }

  async getWorkspaceEntitlements(
    workspaceId: string,
    now: Date = new Date(),
  ): Promise<WorkspaceEntitlements> {
    const map = await this.getEntitlementsMany([workspaceId], now);
    return map.get(workspaceId) as WorkspaceEntitlements;
  }

  /** One round-trip set for any number of workspaces (used by schedulers and workers). */
  async getEntitlementsMany(
    workspaceIds: string[],
    now: Date = new Date(),
  ): Promise<Map<string, WorkspaceEntitlements>> {
    const ids = [...new Set(workspaceIds)];
    const [freeRow, subs] = await Promise.all([
      this.prisma.plans.findUnique({ where: { code: 'FREE' } }),
      ids.length
        ? this.prisma.subscriptions.findMany({
            where: { workspace_id: { in: ids } },
            orderBy: { created_at: 'desc' },
          })
        : Promise.resolve([]),
    ]);
    const planIds = [...new Set(subs.map((s) => s.plan_id))];
    const planRows = planIds.length
      ? await this.prisma.plans.findMany({ where: { id: { in: planIds } } })
      : [];
    const toPlan = (
      row: {
        code: string;
        max_domains: number | null;
        features: unknown;
      } | null,
    ): PlanDefinition | null =>
      row
        ? {
            code: row.code,
            maxDomains: row.max_domains,
            features:
              row.features && typeof row.features === 'object'
                ? (row.features as Record<string, unknown>)
                : {},
          }
        : null;
    const plansById = new Map(planRows.map((p) => [p.id, toPlan(p)]));
    const freePlan = toPlan(freeRow);

    const result = new Map<string, WorkspaceEntitlements>();
    for (const workspaceId of ids) {
      const mine = subs.filter((s) => s.workspace_id === workspaceId);
      // Prefer a live subscription; otherwise show the latest one (e.g. canceled) for display only.
      const chosen =
        mine.find((s) => LIVE_STATUSES.includes(s.status)) ?? mine[0] ?? null;
      const snapshot: SubscriptionSnapshot | null = chosen
        ? {
            id: chosen.id,
            status: chosen.status,
            quantity: chosen.domain_count,
            currentPeriodEnd: chosen.current_period_end,
            cancelAtPeriodEnd: chosen.cancel_at_period_end,
            canceledAt: chosen.canceled_at,
            pastDueSince: chosen.past_due_since,
          }
        : null;
      result.set(
        workspaceId,
        computeWorkspaceEntitlements({
          workspaceId,
          freePlan,
          subscriptionPlan: chosen
            ? (plansById.get(chosen.plan_id) ?? null)
            : null,
          subscription: snapshot,
          now,
          graceDays: this.graceDays(),
        }),
      );
    }
    return result;
  }

  async getWorkspaceIdForDomain(domainId: string): Promise<string | null> {
    const row = await this.prisma.domains.findUnique({
      where: { id: domainId },
      select: { workspace_id: true },
    });
    return row?.workspace_id ?? null;
  }

  // -------- decisions -------------------------------------------------

  /** Capacity check for saving a domain. The database trigger remains the race-proof backstop. */
  async canAddDomain(workspaceId: string): Promise<EntitlementDecision> {
    const e = await this.getWorkspaceEntitlements(workspaceId);
    const used = await this.prisma.domains.count({
      where: { workspace_id: workspaceId, deleted_at: null },
    });
    if (used >= e.maxSavedDomains) {
      return {
        allowed: false,
        code: 'DOMAIN_LIMIT_REACHED',
        reason: `A workspace can hold up to ${e.maxSavedDomains} saved domains.`,
      };
    }
    return { allowed: true };
  }

  /** Manual scans are part of Free and are always allowed for workspace members. */
  canRunManualScan(): EntitlementDecision {
    return { allowed: true };
  }

  async canEnableMonitoring(workspaceId: string): Promise<EntitlementDecision> {
    return this.recurringDecision(workspaceId, 'scheduledMonitoring');
  }

  /**
   * With a domainId the check is per protected domain: the workspace needs live Protect AND the
   * domain must be an active monitor on that subscription (paying for 1 domain covers 1 domain).
   */
  async canProcessContinuousDmarc(
    workspaceId: string,
    domainId?: string,
  ): Promise<EntitlementDecision> {
    return this.recurringDecision(workspaceId, 'continuousDmarc', domainId);
  }

  async canEnableLookalikeMonitoring(
    workspaceId: string,
  ): Promise<EntitlementDecision> {
    return this.recurringDecision(workspaceId, 'lookalikeMonitoring');
  }

  async canSendAutomatedAlerts(
    workspaceId: string,
    domainId?: string,
  ): Promise<EntitlementDecision> {
    return this.recurringDecision(workspaceId, 'automatedAlerts', domainId);
  }

  /**
   * A domain can only be protected by the subscription of its own workspace, and only while
   * the purchased quantity has a free slot (re-protecting an already protected domain is idempotent).
   */
  async canProtectDomain(
    workspaceId: string,
    domainId: string,
  ): Promise<EntitlementDecision> {
    const e = await this.getWorkspaceEntitlements(workspaceId);
    const base = this.decide(e, 'scheduledMonitoring');
    if (!base.allowed || !e.subscription) return base;

    const domain = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        workspace_id: workspaceId,
        deleted_at: null,
        verified_at: { not: null },
      },
      select: { id: true },
    });
    if (!domain) {
      return {
        allowed: false,
        code: 'DOMAIN_NOT_ELIGIBLE',
        reason:
          'The domain must be verified and belong to this workspace to be protected.',
      };
    }
    const alreadyProtected = await this.prisma.monitoring_domains.findFirst({
      where: {
        domain_id: domainId,
        active: true,
        subscription_id: e.subscription.id,
      },
      select: { id: true },
    });
    if (alreadyProtected) {
      return { allowed: true, subscriptionId: e.subscription.id };
    }
    const used = await this.prisma.monitoring_domains.count({
      where: { subscription_id: e.subscription.id, active: true },
    });
    if (used >= e.subscription.quantity) {
      return {
        allowed: false,
        code: 'NO_PROTECTED_CAPACITY',
        reason:
          'All purchased protected-domain slots are in use. The workspace owner can increase the quantity.',
      };
    }
    return { allowed: true, subscriptionId: e.subscription.id };
  }

  /** Workers: which of these workspaces currently hold a recurring feature? One query set, no N+1. */
  async filterEntitledWorkspaceIds(
    workspaceIds: string[],
    feature: RecurringFeature,
    now: Date = new Date(),
  ): Promise<Set<string>> {
    const map = await this.getEntitlementsMany(workspaceIds, now);
    const out = new Set<string>();
    for (const [id, e] of map) {
      if (e[feature]) out.add(id);
    }
    return out;
  }

  /**
   * Workers: keep only monitors that are covered by their own workspace's live subscription.
   * A monitor with no subscription (legacy, pre-billing) never counts as entitled, and a monitor
   * attached to a different subscription than the workspace's current one does not either.
   */
  async filterEntitledMonitors<
    T extends { workspace_id: string | null; subscription_id: string | null },
  >(
    monitors: T[],
    feature: RecurringFeature,
    now: Date = new Date(),
  ): Promise<T[]> {
    const workspaceIds = monitors
      .map((m) => m.workspace_id)
      .filter((id): id is string => typeof id === 'string');
    const map = await this.getEntitlementsMany(workspaceIds, now);
    return monitors.filter((m) => {
      if (!m.workspace_id || !m.subscription_id) return false;
      const e = map.get(m.workspace_id);
      return Boolean(
        e && e[feature] && e.subscription?.id === m.subscription_id,
      );
    });
  }

  // -------- assertions ------------------------------------------------

  assertAllowed(decision: EntitlementDecision): void {
    if (decision.allowed) return;
    throw new HttpException(
      {
        statusCode: HttpStatus.PAYMENT_REQUIRED,
        error: 'Payment Required',
        message: decision.reason ?? PROTECT_REQUIRED_MESSAGE,
        code: decision.code ?? 'PROTECT_REQUIRED',
      },
      HttpStatus.PAYMENT_REQUIRED,
    );
  }

  async assertCanAddDomain(workspaceId: string): Promise<void> {
    const decision = await this.canAddDomain(workspaceId);
    if (!decision.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.CONFLICT,
          error: 'Conflict',
          message: decision.reason,
          code: decision.code,
        },
        HttpStatus.CONFLICT,
      );
    }
  }

  async assertCanProtectDomain(
    workspaceId: string,
    domainId: string,
  ): Promise<string> {
    const decision = await this.canProtectDomain(workspaceId, domainId);
    this.assertAllowed(decision);
    return decision.subscriptionId as string;
  }

  /** Billing is controlled by the workspace OWNER only. Non-members get a 404 (no enumeration). */
  async assertWorkspaceBillingPermission(
    userId: string,
    workspaceId: string,
  ): Promise<void> {
    const membership = await this.workspaceAccess.assertMembership(
      userId,
      workspaceId,
    );
    if (membership.role !== 'OWNER') {
      throw new ForbiddenException(
        'Only the workspace owner can manage billing.',
      );
    }
  }

  /** OWNER and ADMIN may see billing state; ordinary members and viewers may not. */
  async assertWorkspaceBillingView(
    userId: string,
    workspaceId: string,
  ): Promise<void> {
    const membership = await this.workspaceAccess.assertMembership(
      userId,
      workspaceId,
    );
    this.workspaceAccess.assertCanAdmin(membership);
  }

  // -------- internals -------------------------------------------------

  private async recurringDecision(
    workspaceId: string,
    feature:
      | 'scheduledMonitoring'
      | 'continuousDmarc'
      | 'lookalikeMonitoring'
      | 'automatedAlerts',
    domainId?: string,
  ): Promise<EntitlementDecision> {
    const e = await this.getWorkspaceEntitlements(workspaceId);
    const decision = this.decide(e, feature);
    if (!decision.allowed || !domainId || !e.subscription) return decision;
    const protectedMonitor = await this.prisma.monitoring_domains.findFirst({
      where: {
        domain_id: domainId,
        active: true,
        subscription_id: e.subscription.id,
      },
      select: { id: true },
    });
    if (!protectedMonitor) {
      return {
        allowed: false,
        code: 'PROTECT_REQUIRED',
        reason: PROTECT_REQUIRED_MESSAGE,
      };
    }
    return decision;
  }

  private decide(
    e: WorkspaceEntitlements,
    feature:
      | 'scheduledMonitoring'
      | 'continuousDmarc'
      | 'lookalikeMonitoring'
      | 'automatedAlerts',
  ): EntitlementDecision {
    if (e[feature]) {
      return { allowed: true, subscriptionId: e.subscription?.id };
    }
    if (e.subscription?.reason === 'PAST_DUE_GRACE_EXPIRED') {
      return {
        allowed: false,
        code: 'PAYMENT_GRACE_EXPIRED',
        reason:
          'Payment is overdue and the grace period has ended. Update the payment method to restore Protect.',
      };
    }
    return {
      allowed: false,
      code: 'PROTECT_REQUIRED',
      reason: PROTECT_REQUIRED_MESSAGE,
    };
  }
}
