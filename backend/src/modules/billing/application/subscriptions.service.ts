import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { SubscriptionStatus } from '../domain/entitlements';
import { BillingCustomerService } from './billing-customer.service';
import { EntitlementsService } from './entitlements.service';
import { ProtectActivationRegistry } from './protect-activation.registry';
import {
  PAYMENT_PROVIDER,
  PaymentProviderPort,
  ProviderInvoice,
} from './payment-provider.port';
import { withAuditContext } from '../../../common/audit/with-audit-context';

export const PROTECT_PRODUCT_CODE = 'PROTECT_PER_DOMAIN';

export interface ProviderSubscriptionState {
  workspaceId: string;
  provider: string;
  providerSubscriptionId: string;
  providerCustomerId?: string | null;
  providerPriceId?: string | null;
  status: SubscriptionStatus;
  quantity: number;
  currentPeriodStart?: Date | null;
  currentPeriodEnd?: Date | null;
  cancelAtPeriodEnd?: boolean;
  canceledAt?: Date | null;
  /** Required only the first time a subscription is seen: must be an OWNER of the workspace. */
  purchaserUserId?: string;
  productCode?: string;
}

function dbMessage(error: unknown): string {
  return error instanceof Error ? error.message : '';
}

/** Protect subscription lifecycle, provider-agnostic. One subscription per workspace. */
@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger(SubscriptionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaceAccess: WorkspaceAccessService,
    private readonly entitlements: EntitlementsService,
    private readonly customers: BillingCustomerService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProviderPort,
    private readonly activation?: ProtectActivationRegistry,
  ) {}

  /** Any workspace member may read what their workspace is entitled to. */
  async getEntitlements(userId: string, workspaceId: string) {
    const membership = await this.workspaceAccess.assertMembership(
      userId,
      workspaceId,
    );
    this.workspaceAccess.assertCanView(membership);
    return this.entitlements.getWorkspaceEntitlements(workspaceId);
  }

  /** OWNER/ADMIN summary: entitlements plus usage. */
  async getBillingSummary(userId: string, workspaceId: string) {
    await this.entitlements.assertWorkspaceBillingView(userId, workspaceId);
    const e = await this.entitlements.getWorkspaceEntitlements(workspaceId);
    const [savedDomains, eligibleDomains, protectedDomains] = await Promise.all(
      [
        this.prisma.domains.count({
          where: { workspace_id: workspaceId, deleted_at: null },
        }),
        this.prisma.domains.count({
          where: {
            workspace_id: workspaceId,
            deleted_at: null,
            verified_at: { not: null },
          },
        }),
        e.subscription
          ? this.prisma.monitoring_domains.count({
              where: { subscription_id: e.subscription.id, active: true },
            })
          : Promise.resolve(0),
      ],
    );
    return {
      entitlements: e,
      usage: { savedDomains, eligibleDomains, protectedDomains },
      paymentsAvailable: this.provider.code !== null,
    };
  }

  async startCheckout(
    userId: string,
    workspaceId: string,
    quantity: number,
    domainIds?: string[],
  ) {
    await this.entitlements.assertWorkspaceBillingPermission(
      userId,
      workspaceId,
    );
    const e = await this.entitlements.getWorkspaceEntitlements(workspaceId);
    if (
      e.subscription &&
      (e.tier === 'PROTECT' ||
        (e.subscription.status !== undefined &&
          !['CANCELED', 'INCOMPLETE_EXPIRED'].includes(e.subscription.status)))
    ) {
      throw new ConflictException(
        'This workspace already has an active or pending Protect subscription.',
      );
    }
    this.assertQuantityWithinCap(quantity, e.maxSavedDomains);
    await this.assertQuantityWithinEligible(workspaceId, quantity);
    if (domainIds && domainIds.length > 0) {
      if (domainIds.length !== quantity) {
        throw new ConflictException(
          'The number of selected domains must match the quantity.',
        );
      }
      const eligible = await this.verifiedWorkspaceDomainIds(
        workspaceId,
        domainIds,
      );
      if (eligible.length !== new Set(domainIds).size) {
        throw new ConflictException(
          'Every selected domain must be a verified domain in this workspace.',
        );
      }
    }
    const customerId = await this.customers.getOrCreate(workspaceId, userId);
    return this.provider.createSubscriptionCheckout({
      workspaceId,
      customerId,
      quantity,
      purchaserUserId: userId,
      domainIds: domainIds && domainIds.length > 0 ? domainIds : undefined,
    });
  }

  /**
   * Domains the owner chose before paying, for the "activate your chosen domains" step. A hint
   * only: it is read from the provider, re-validated against this workspace, and never enables
   * protection by itself (enabling still goes through the monitoring entitlement checks).
   */
  async getSelectedDomains(userId: string, workspaceId: string) {
    await this.entitlements.assertWorkspaceBillingView(userId, workspaceId);
    const sub = await this.prisma.subscriptions.findFirst({
      where: {
        workspace_id: workspaceId,
        status: { in: ['TRIALING', 'ACTIVE', 'PAST_DUE'] },
      },
      orderBy: { created_at: 'desc' },
    });
    const providerId =
      sub?.provider_subscription_id ?? sub?.stripe_subscription_id ?? null;
    if (!sub || !providerId) return { domainIds: [] as string[] };
    const chosen = await this.provider.getSelectedDomainIds({
      providerSubscriptionId: providerId,
    });
    return {
      domainIds: await this.verifiedWorkspaceDomainIds(workspaceId, chosen),
    };
  }

  /** Nobody can pay for more protected slots than the workspace has verified domains to protect. */
  private async assertQuantityWithinEligible(
    workspaceId: string,
    quantity: number,
  ): Promise<void> {
    const eligible = await this.prisma.domains.count({
      where: {
        workspace_id: workspaceId,
        deleted_at: null,
        verified_at: { not: null },
      },
    });
    if (quantity > eligible) {
      throw new ConflictException(
        `Only ${eligible} verified ${eligible === 1 ? 'domain is' : 'domains are'} available to protect. Verify more domains or choose a smaller quantity.`,
      );
    }
  }

  /**
   * First activation only: once a paid subscription has never covered any domain, protect the
   * domains the owner picked at checkout (read back from the provider, re-validated against the
   * workspace). It never repeats, so a domain the owner later un-protects stays un-protected, and
   * every enable goes through the normal entitlement checks. Failures are logged, never thrown:
   * the manual activation step remains available.
   */
  async autoActivateChosenDomains(subscriptionId: string): Promise<number> {
    const port = this.activation?.get();
    if (!port) return 0;
    try {
      const sub = await this.prisma.subscriptions.findUnique({
        where: { id: subscriptionId },
      });
      if (!sub || !['ACTIVE', 'TRIALING'].includes(sub.status)) return 0;
      const providerId =
        sub.provider_subscription_id ?? sub.stripe_subscription_id;
      if (!providerId) return 0;
      const everCovered = await this.prisma.monitoring_domains.count({
        where: { subscription_id: sub.id },
      });
      if (everCovered > 0) return 0;
      const chosen = await this.provider.getSelectedDomainIds({
        providerSubscriptionId: providerId,
      });
      const eligible = (
        await this.verifiedWorkspaceDomainIds(sub.workspace_id, chosen)
      ).slice(0, sub.domain_count);
      let activated = 0;
      for (const domainId of eligible) {
        try {
          await port.enableProtection(domainId, sub.user_id);
          activated += 1;
        } catch (error) {
          this.logger.warn(
            `Auto-activation skipped subscription=${sub.id} domain=${domainId}: ${error instanceof Error ? error.message : 'unknown'}`,
          );
        }
      }
      if (activated > 0) {
        await this.audit(
          sub.user_id,
          'billing.protect_auto_activated',
          sub.id,
          {
            domains: activated,
          },
        );
      }
      return activated;
    } catch (error) {
      this.logger.warn(
        `Auto-activation failed subscription=${subscriptionId}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return 0;
    }
  }

  private async verifiedWorkspaceDomainIds(
    workspaceId: string,
    domainIds: string[],
  ): Promise<string[]> {
    if (domainIds.length === 0) return [];
    const rows = await this.prisma.domains.findMany({
      where: {
        id: { in: [...new Set(domainIds)] },
        workspace_id: workspaceId,
        deleted_at: null,
        verified_at: { not: null },
      },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** OWNER changes the protected-domain quantity; the provider is updated first, then the database. */
  async changeQuantity(userId: string, workspaceId: string, quantity: number) {
    await this.entitlements.assertWorkspaceBillingPermission(
      userId,
      workspaceId,
    );
    const sub = await this.requireLiveSubscription(workspaceId);
    const e = await this.entitlements.getWorkspaceEntitlements(workspaceId);
    if (e.tier !== 'PROTECT') {
      throw new ConflictException(
        'The subscription is not active; update the payment method first.',
      );
    }
    this.assertQuantityWithinCap(quantity, e.maxSavedDomains);
    await this.assertQuantityWithinEligible(workspaceId, quantity);
    const protectedNow = await this.prisma.monitoring_domains.count({
      where: { subscription_id: sub.id, active: true },
    });
    if (quantity < protectedNow) {
      throw new ConflictException(
        `${protectedNow} domains are currently protected. Remove protection from some domains first.`,
      );
    }
    if (!sub.provider_subscription_id && !sub.stripe_subscription_id) {
      throw new ConflictException(
        'The subscription has no provider reference.',
      );
    }
    const outcome = await this.provider.updateSubscriptionQuantity({
      workspaceId,
      providerSubscriptionId: (sub.provider_subscription_id ??
        sub.stripe_subscription_id) as string,
      quantity,
    });
    if (outcome.status === 'REQUIRES_PAYMENT') {
      // The increase awaits confirmation on the hosted page. Nothing is granted: a webhook syncs domain_count only once the provider confirms the update.
      await this.audit(userId, 'billing.quantity_payment_required', sub.id, {
        from: sub.domain_count,
        to: quantity,
      });
      return {
        ...(await this.entitlements.getWorkspaceEntitlements(workspaceId)),
        quantityChange: {
          status: 'REQUIRES_PAYMENT' as const,
          requestedQuantity: quantity,
          paymentUrl: outcome.paymentUrl,
        },
      };
    }
    try {
      await this.prisma.subscriptions.update({
        where: { id: sub.id },
        data: { domain_count: quantity },
      });
    } catch (error) {
      // The provider is the billing source of truth; a later provider event reconciles this row.
      this.logger.error(
        `Quantity updated at provider but not locally subscription=${sub.id}`,
      );
      throw this.translateDbError(error);
    }
    await this.audit(userId, 'billing.quantity_changed', sub.id, {
      from: sub.domain_count,
      to: quantity,
    });
    return {
      ...(await this.entitlements.getWorkspaceEntitlements(workspaceId)),
      quantityChange: { status: 'APPLIED' as const },
    };
  }

  /** Cancellation takes effect at the end of the paid period; access follows provider status. */
  async cancelAtPeriodEnd(userId: string, workspaceId: string) {
    await this.entitlements.assertWorkspaceBillingPermission(
      userId,
      workspaceId,
    );
    const sub = await this.requireLiveSubscription(workspaceId);
    const providerRef =
      sub.provider_subscription_id ?? sub.stripe_subscription_id;
    if (!providerRef) {
      throw new ConflictException(
        'The subscription has no provider reference.',
      );
    }
    await this.provider.cancelSubscriptionAtPeriodEnd({
      providerSubscriptionId: providerRef,
    });
    await this.prisma.subscriptions.update({
      where: { id: sub.id },
      data: { cancel_at_period_end: true },
    });
    await this.audit(userId, 'billing.cancel_at_period_end', sub.id, {});
    return this.entitlements.getWorkspaceEntitlements(workspaceId);
  }

  /** Undo a pending cancellation while the paid period is still running (OWNER). */
  async reactivate(userId: string, workspaceId: string) {
    await this.entitlements.assertWorkspaceBillingPermission(
      userId,
      workspaceId,
    );
    const sub = await this.requireLiveSubscription(workspaceId);
    if (!sub.cancel_at_period_end) {
      throw new ConflictException('The subscription is not set to cancel.');
    }
    await this.provider.reactivateSubscription({
      providerSubscriptionId: this.providerRef(sub),
    });
    await this.prisma.subscriptions.update({
      where: { id: sub.id },
      data: { cancel_at_period_end: false },
    });
    await this.audit(userId, 'billing.reactivated', sub.id, {});
    return this.entitlements.getWorkspaceEntitlements(workspaceId);
  }

  /**
   * Ends the subscription immediately (OWNER). Protection stops now; history is kept. No refund or
   * proration is issued: refunds follow the approved business policy, handled outside this call.
   */
  async cancelImmediately(userId: string, workspaceId: string) {
    await this.entitlements.assertWorkspaceBillingPermission(
      userId,
      workspaceId,
    );
    const sub = await this.requireLiveSubscription(workspaceId);
    await this.provider.cancelSubscriptionImmediately({
      providerSubscriptionId: this.providerRef(sub),
    });
    await this.prisma.subscriptions.update({
      where: { id: sub.id },
      data: {
        status: 'CANCELED',
        canceled_at: new Date(),
        cancel_at_period_end: false,
      },
    });
    await this.audit(userId, 'billing.canceled_immediately', sub.id, {});
    return this.entitlements.getWorkspaceEntitlements(workspaceId);
  }

  /** Stripe Customer Portal link (OWNER). Only for workspaces that already have a customer. */
  async createPortalSession(userId: string, workspaceId: string) {
    await this.entitlements.assertWorkspaceBillingPermission(
      userId,
      workspaceId,
    );
    const customerId = await this.customers.findExisting(workspaceId);
    if (!customerId) {
      throw new ConflictException(
        'This workspace has no billing account yet. Start a purchase first.',
      );
    }
    return this.provider.createPortalSession({ customerId, workspaceId });
  }

  /**
   * Local financial record for the workspace: subscription payments, Done for You payments and
   * refunds, newest first. OWNER/ADMIN may read it; it is always scoped to the workspace.
   */
  async listPayments(
    userId: string,
    workspaceId: string,
    limit: number,
    cursor?: string,
  ) {
    await this.entitlements.assertWorkspaceBillingView(userId, workspaceId);
    const rows = await this.prisma.payments.findMany({
      where: {
        OR: [
          { subscriptions: { workspace_id: workspaceId } },
          { orders: { workspace_id: workspaceId } },
        ],
      },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        amount_minor: true,
        currency: true,
        status: true,
        method: true,
        receipt_url: true,
        created_at: true,
        subscription_id: true,
        order_id: true,
        orders: { select: { domain_name: true } },
      },
    });
    const page = rows.slice(0, limit);
    return {
      items: page.map((r) => ({
        id: r.id,
        amountMinor: r.amount_minor,
        currency: r.currency,
        status: r.status,
        kind: r.method === 'refund' ? 'REFUND' : 'PAYMENT',
        receiptUrl: r.receipt_url,
        createdAt: r.created_at.toISOString(),
        subscriptionId: r.subscription_id,
        orderId: r.order_id,
        domainName: r.orders?.domain_name ?? null,
      })),
      nextCursor:
        rows.length > limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /** Invoices come straight from the provider (not stored locally). */
  async listInvoices(
    userId: string,
    workspaceId: string,
  ): Promise<ProviderInvoice[]> {
    await this.entitlements.assertWorkspaceBillingView(userId, workspaceId);
    const customerId = await this.customers.findExisting(workspaceId);
    if (!customerId) return [];
    return this.provider.listInvoices({ customerId, limit: 24 });
  }

  private providerRef(sub: {
    provider_subscription_id: string | null;
    stripe_subscription_id: string | null;
  }): string {
    const ref = sub.provider_subscription_id ?? sub.stripe_subscription_id;
    if (!ref) {
      throw new ConflictException(
        'The subscription has no provider reference.',
      );
    }
    return ref;
  }

  /**
   * Applies a provider-reported subscription state. Idempotent: replaying the same state changes
   * nothing. Intended for verified provider events (phase 6); it never trusts a checkout redirect.
   * Cancellation never deletes history: the database trigger only deactivates monitors.
   */
  async applyProviderState(state: ProviderSubscriptionState) {
    const product = await this.prisma.products.findFirst({
      where: {
        code: state.productCode ?? PROTECT_PRODUCT_CODE,
        type: 'SUBSCRIPTION',
      },
    });
    if (!product?.plan_id) {
      throw new NotFoundException('Protect product is not configured.');
    }
    const canceledAt =
      state.status === 'CANCELED'
        ? (state.canceledAt ?? new Date())
        : (state.canceledAt ?? null);
    const data = {
      status: state.status,
      domain_count: state.quantity,
      current_period_start: state.currentPeriodStart ?? null,
      current_period_end: state.currentPeriodEnd ?? null,
      cancel_at_period_end: state.cancelAtPeriodEnd ?? false,
      canceled_at: canceledAt,
      provider_customer_id: state.providerCustomerId ?? null,
      provider_price_id: state.providerPriceId ?? null,
    };

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.subscriptions.findFirst({
          where: {
            provider: state.provider,
            provider_subscription_id: state.providerSubscriptionId,
          },
        });
        if (existing) {
          if (existing.workspace_id !== state.workspaceId) {
            throw new ConflictException(
              'Provider subscription belongs to a different workspace.',
            );
          }
          const updated = await tx.subscriptions.update({
            where: { id: existing.id },
            data,
          });
          return {
            subscriptionId: updated.id,
            created: false,
            status: updated.status,
          };
        }
        if (!state.purchaserUserId) {
          throw new ConflictException(
            'A purchaser (workspace owner) is required to create a subscription.',
          );
        }
        const created = await tx.subscriptions.create({
          data: {
            ...data,
            workspace_id: state.workspaceId,
            user_id: state.purchaserUserId,
            product_id: product.id,
            product_type: 'SUBSCRIPTION',
            plan_id: product.plan_id as string,
            provider: state.provider,
            provider_subscription_id: state.providerSubscriptionId,
          },
        });
        return {
          subscriptionId: created.id,
          created: true,
          status: created.status,
        };
      });
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      throw this.translateDbError(error);
    }
  }

  // -------- helpers ---------------------------------------------------

  private async requireLiveSubscription(workspaceId: string) {
    const sub = await this.prisma.subscriptions.findFirst({
      where: {
        workspace_id: workspaceId,
        status: { in: ['TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'PAUSED'] },
      },
      orderBy: { created_at: 'desc' },
    });
    if (!sub) {
      throw new NotFoundException('This workspace has no subscription.');
    }
    return sub;
  }

  private assertQuantityWithinCap(quantity: number, maxSavedDomains: number) {
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new ConflictException('Quantity must be at least 1.');
    }
    if (quantity > maxSavedDomains) {
      throw new ConflictException(
        `Quantity cannot exceed ${maxSavedDomains} domains.`,
      );
    }
  }

  /** Surfaces database integrity rules as safe 409s without leaking internals. */
  private translateDbError(error: unknown): Error {
    const message = dbMessage(error);
    if (
      /eligible|exceeds the limit|still monitored|Only a workspace OWNER|different workspace|cannot move/i.test(
        message,
      )
    ) {
      return new ConflictException(
        'The subscription change violates workspace billing rules.',
      );
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      return error;
    }
    return error instanceof Error ? error : new Error('Billing update failed');
  }

  private async audit(
    userId: string,
    action: string,
    subscriptionId: string,
    after: Record<string, unknown>,
  ) {
    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: userId,
        action,
        entity_type: 'subscription',
        entity_id: subscriptionId,
        after: after as Prisma.InputJsonValue,
      }),
    });
  }
}
