import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  order_status,
  payment_status,
  sub_status,
} from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StripeWebhookService } from '../../billing/application/stripe-webhook.service';
import { AdminAuditContext, adminAuditData } from './admin-audit';

/**
 * Read-only, platform-wide billing visibility for ADMIN users.
 *
 * It only reads rows the billing module already writes (subscriptions, payments, orders); it never
 * calls Stripe and never mutates anything. Raw provider identifiers and receipt URLs are not
 * returned. Entitlement decisions (grace periods etc.) stay in EntitlementsService, so this
 * reports stored facts only.
 */
@Injectable()
export class AdminBillingService {
  private readonly logger = new Logger(AdminBillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly webhooks: StripeWebhookService,
  ) {}

  /**
   * Webhook events that could not be applied (reconciliation_status set). The raw payload is never
   * returned; only identifiers, the sanitised error and status.
   */
  async listWebhookEvents(
    page: number,
    limit: number,
    reconciliationStatus?: 'NEEDS_REVIEW' | 'RESOLVED',
  ) {
    const where: Prisma.billing_webhook_eventsWhereInput = {
      reconciliation_status: reconciliationStatus ?? { not: null },
    };
    const [rows, total] = await Promise.all([
      this.prisma.billing_webhook_events.findMany({
        where,
        orderBy: { received_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          provider_event_id: true,
          type: true,
          received_at: true,
          processed_at: true,
          error: true,
          reconciliation_status: true,
          payload_redacted_at: true,
        },
      }),
      this.prisma.billing_webhook_events.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        providerEventId: r.provider_event_id,
        type: r.type,
        receivedAt: r.received_at,
        processedAt: r.processed_at,
        error: r.error,
        reconciliationStatus: r.reconciliation_status,
        replayable: r.payload_redacted_at === null,
      })),
      total,
      page,
      limit,
    };
  }

  /**
   * Replays a NEEDS_REVIEW event after staff fixed the cause. Only events flagged for
   * reconciliation can be replayed, and every attempt is audited.
   */
  async replayWebhookEvent(
    eventId: string,
    actorUserId: string,
    ctx?: AdminAuditContext,
  ) {
    const row = await this.prisma.billing_webhook_events.findUnique({
      where: { id: eventId },
      select: { id: true, type: true, reconciliation_status: true },
    });
    if (!row) throw new NotFoundException('Webhook event not found.');
    if (row.reconciliation_status !== 'NEEDS_REVIEW') {
      throw new ConflictException(
        'Only events awaiting reconciliation can be replayed.',
      );
    }
    let outcome: Awaited<ReturnType<StripeWebhookService['replayStoredEvent']>>;
    try {
      outcome = await this.webhooks.replayStoredEvent(eventId);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown';
      this.logger.warn(`Webhook replay failed event=${eventId}: ${message}`);
      await this.writeReplayAudit(
        actorUserId,
        eventId,
        row.type,
        'FAILED',
        ctx,
      );
      if (error instanceof HttpException) throw error;
      throw new ConflictException(
        'The event could not be applied yet. Check the cause and try again.',
      );
    }
    await this.writeReplayAudit(
      actorUserId,
      eventId,
      row.type,
      'RESOLVED',
      ctx,
    );
    return { id: eventId, handled: outcome.handled };
  }

  private async writeReplayAudit(
    actorUserId: string,
    eventId: string,
    eventType: string,
    result: 'RESOLVED' | 'FAILED',
    ctx?: AdminAuditContext,
  ): Promise<void> {
    await this.prisma.audit_logs
      .create({
        data: adminAuditData(
          {
            actorUserId,
            action: 'billing.webhook_replayed',
            entityType: 'billing_webhook_event',
            entityId: eventId,
            after: { eventType, result },
          },
          ctx,
        ),
      })
      .catch((e: unknown) =>
        this.logger.error(
          `Could not write replay audit event=${eventId}: ${e instanceof Error ? e.message : 'unknown'}`,
        ),
      );
  }

  async overview() {
    const [subs, orders, payments] = await Promise.all([
      this.prisma.subscriptions.groupBy({
        by: ['status'],
        _count: { _all: true },
        _sum: { domain_count: true },
      }),
      this.prisma.orders.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.payments.groupBy({
        by: ['status', 'currency'],
        _count: { _all: true },
        _sum: { amount_minor: true },
      }),
    ]);
    return {
      subscriptions: subs.map((s) => ({
        status: s.status,
        count: s._count._all,
        protectedDomains: s._sum.domain_count ?? 0,
      })),
      orders: orders.map((o) => ({ status: o.status, count: o._count._all })),
      payments: payments.map((p) => ({
        status: p.status,
        currency: p.currency.trim(),
        count: p._count._all,
        totalMinor: p._sum.amount_minor ?? 0,
      })),
    };
  }

  async listSubscriptions(
    page: number,
    limit: number,
    status?: sub_status,
    search?: string,
  ) {
    const term = search?.trim();
    const where: Prisma.subscriptionsWhereInput = {
      ...(status ? { status } : {}),
      ...(term
        ? {
            OR: [
              { workspaces: { name: { contains: term, mode: 'insensitive' } } },
              { users: { email: { contains: term, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.subscriptions.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          status: true,
          domain_count: true,
          unit_amount_minor: true,
          currency: true,
          current_period_end: true,
          cancel_at_period_end: true,
          canceled_at: true,
          created_at: true,
          workspaces: { select: { id: true, name: true } },
          users: { select: { email: true } },
        },
      }),
      this.prisma.subscriptions.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        status: r.status,
        quantity: r.domain_count,
        unitAmountMinor: r.unit_amount_minor,
        currency: r.currency.trim(),
        currentPeriodEnd: r.current_period_end,
        cancelAtPeriodEnd: r.cancel_at_period_end,
        canceledAt: r.canceled_at,
        createdAt: r.created_at,
        workspaceId: r.workspaces.id,
        workspaceName: r.workspaces.name,
        ownerEmail: r.users.email,
      })),
      total,
      page,
      limit,
    };
  }

  async listPayments(
    page: number,
    limit: number,
    status?: payment_status,
    search?: string,
  ) {
    const term = search?.trim();
    const where: Prisma.paymentsWhereInput = {
      ...(status ? { status } : {}),
      ...(term
        ? {
            OR: [
              {
                subscriptions: {
                  workspaces: { name: { contains: term, mode: 'insensitive' } },
                },
              },
              {
                orders: {
                  customer_email: { contains: term, mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.payments.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          status: true,
          amount_minor: true,
          currency: true,
          method: true,
          created_at: true,
          subscription_id: true,
          order_id: true,
          subscriptions: { select: { workspaces: { select: { name: true } } } },
          orders: { select: { customer_email: true } },
        },
      }),
      this.prisma.payments.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        status: r.status,
        amountMinor: r.amount_minor,
        currency: r.currency.trim(),
        method: r.method,
        createdAt: r.created_at,
        kind: r.order_id ? 'DONE_FOR_YOU' : 'PROTECT',
        workspaceName: r.subscriptions?.workspaces.name ?? null,
        customerEmail: r.orders?.customer_email ?? null,
      })),
      total,
      page,
      limit,
    };
  }

  async listOrders(
    page: number,
    limit: number,
    status?: order_status,
    search?: string,
  ) {
    const term = search?.trim();
    const where: Prisma.ordersWhereInput = {
      ...(status ? { status } : {}),
      ...(term
        ? {
            OR: [
              { customer_email: { contains: term, mode: 'insensitive' } },
              { domain_name: { contains: term, mode: 'insensitive' } },
              { workspaces: { name: { contains: term, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.orders.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          status: true,
          customer_email: true,
          domain_name: true,
          amount_minor: true,
          currency: true,
          paid_at: true,
          created_at: true,
          workspaces: { select: { id: true, name: true } },
          service_jobs: { select: { id: true, status: true } },
        },
      }),
      this.prisma.orders.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        status: r.status,
        customerEmail: r.customer_email,
        domainName: r.domain_name,
        amountMinor: r.amount_minor,
        currency: r.currency.trim(),
        paidAt: r.paid_at,
        createdAt: r.created_at,
        workspaceId: r.workspaces?.id ?? null,
        workspaceName: r.workspaces?.name ?? null,
        serviceJobId: r.service_jobs?.id ?? null,
        serviceJobStatus: r.service_jobs?.status ?? null,
      })),
      total,
      page,
      limit,
    };
  }
}
