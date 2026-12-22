import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import Stripe from 'stripe';
import { resolveIpHashSecret } from '../../../config/env.validation';
import { hashIp } from '../../auth/domain/auth.types';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { BillingCustomerService } from '../../billing/application/billing-customer.service';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import {
  PAYMENT_PROVIDER,
  PaymentProviderPort,
} from '../../billing/application/payment-provider.port';
import { STRIPE_CLIENT } from '../../billing/infrastructure/stripe/stripe.constants';
import { CompletionReport } from '../domain/completion-report';
import { followUpFromMetadata } from '../domain/dfy-follow-up';
import { DoneForYouJobsService } from './done-for-you-jobs.service';
import { OrderMetadataWriter } from './order-metadata.writer';
import {
  buildScopeRecord,
  DfyFixesApprovalRecord,
  DfyScopeError,
  DfyScopeRecord,
  fixesApprovalFromMetadata,
  scopeFromMetadata,
} from '../domain/dfy-scope';
import {
  deriveOrderStatus,
  deriveProgress,
  JobStatusDb,
  OrderStatusDb,
} from '../domain/order-status';
import { isWaitingStatus } from '../domain/dfy-stale';
import { withAuditContext } from '../../../common/audit/with-audit-context';

export const DONE_FOR_YOU_PRODUCT_CODE = 'DONE_FOR_YOU';
const OPEN_JOB: JobStatusDb[] = ['DONE', 'CANCELED'];

export interface PaidCheckoutInput {
  eventId: string;
  sessionId: string;
  orderId: string;
  workspaceId: string;
  paymentIntentId: string | null;
  paymentStatus: string;
  amountTotal: number | null;
  currency: string | null;
  receiptUrl: string | null;
  /** Stripe charge id (ch_...), used to match later refunds and disputes. */
  chargeId?: string | null;
}

export interface OrderOutcome {
  handled: boolean;
  reason?: string;
}

/**
 * Builds the markPaid input from a Checkout Session retrieved from Stripe (with
 * payment_intent.latest_charge expanded). Shared by the webhook and the sync-on-return
 * confirmation so both apply identical facts.
 */
export function paidCheckoutInputFromSession(
  session: Stripe.Checkout.Session,
  eventId: string,
): PaidCheckoutInput {
  const { orderId = '', workspaceId = '' } = session.metadata ?? {};
  const intent =
    session.payment_intent && typeof session.payment_intent !== 'string'
      ? session.payment_intent
      : null;
  const charge =
    intent?.latest_charge && typeof intent.latest_charge !== 'string'
      ? intent.latest_charge
      : null;
  return {
    eventId,
    sessionId: session.id,
    orderId,
    workspaceId,
    paymentIntentId:
      intent?.id ??
      (typeof session.payment_intent === 'string'
        ? session.payment_intent
        : null),
    paymentStatus: session.payment_status,
    amountTotal: session.amount_total,
    currency: session.currency,
    receiptUrl: charge?.receipt_url ?? null,
    chargeId:
      charge?.id ??
      (typeof intent?.latest_charge === 'string' ? intent.latest_charge : null),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

type OrderRow = Prisma.ordersGetPayload<Record<string, never>>;

function metadataOf(value: Prisma.JsonValue | null): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

/**
 * Done for You orders: one-time Stripe payment per domain, independent of Protect.
 * Trust model matches subscriptions: an order becomes PAID only via markPaid from Stripe-read
 * state: a verified webhook, or confirmCheckout, which re-reads the session from Stripe.
 * Never from client-supplied status.
 */
@Injectable()
export class DoneForYouOrdersService {
  private readonly logger = new Logger(DoneForYouOrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly customers: BillingCustomerService,
    private readonly config: ConfigService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProviderPort,
    @Inject(STRIPE_CLIENT) private readonly stripe: Stripe | null,
    private readonly jobs: DoneForYouJobsService,
    private readonly metadataWriter: OrderMetadataWriter,
  ) {}

  private get amountMinor(): number {
    return this.config.get<number>('BILLING_DONE_FOR_YOU_MINOR', 9900);
  }

  // ---------------------------------------------------------------- customer

  private async prepareOrderCreation(
    workspaceId: string,
    userId: string,
    domainId: string,
  ): Promise<{ productId: string; email: string } | null> {
    const existing = await this.findOpenOrder(
      this.prisma,
      workspaceId,
      domainId,
    );
    if (existing) return null;
    const product = await this.prisma.products.findFirst({
      where: { code: DONE_FOR_YOU_PRODUCT_CODE, type: 'ONE_OFF', active: true },
      select: { id: true },
    });
    if (!product) {
      throw new NotFoundException('The Done for You product is not set up.');
    }
    await this.customers.getOrCreate(workspaceId, userId);
    const user = await this.prisma.users.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    return { productId: product.id, email: user?.email ?? '' };
  }

  /** OWNER starts an order for one verified domain of the workspace and gets a Checkout URL. */
  async createOrder(
    userId: string,
    workspaceId: string,
    domainId: string,
    scopeInput: {
      platforms: readonly string[];
      authorisationAccepted: boolean;
      otherPlatformName?: string | null;
      ip: string | null;
    },
  ) {
    await this.entitlements.assertWorkspaceBillingPermission(
      userId,
      workspaceId,
    );
    // Server-side scope cap and authorisation: the UI is not trusted.
    const hashedIp = scopeInput.ip
      ? hashIp(scopeInput.ip, resolveIpHashSecret(this.config))
      : null;
    let scope: DfyScopeRecord;
    try {
      scope = buildScopeRecord({
        ...scopeInput,
        ip: hashedIp,
        userId,
        now: new Date(),
      });
    } catch (error) {
      if (error instanceof DfyScopeError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, workspace_id: workspaceId, deleted_at: null },
      select: { id: true, name: true, verified_at: true },
    });
    if (!domain) throw new NotFoundException('Domain not found.');
    if (!domain.verified_at) {
      throw new ConflictException(
        'Verify ownership of this domain before ordering Done for You.',
      );
    }

    // Fast path without a lock: an existing unpaid order is resumed. Otherwise we resolve the
    // product and customer first (the customer step fails closed with no payment provider, before
    // any order exists) and then create under a lock.
    const prepared = await this.prepareOrderCreation(
      workspaceId,
      userId,
      domain.id,
    );

    const claim = async (): Promise<{
      order: OrderRow;
      resumed: boolean;
    }> => {
      const lockKey = `dfy_order:${workspaceId}:${domain.id}`;
      return this.prisma.$transaction(async (tx) => {
        // orders has no unique constraint on (workspace, domain, PENDING), so concurrent
        // createOrder calls would each insert. A transaction-scoped advisory lock keyed on
        // workspace+domain serialises the find-or-create; the loser re-reads and resumes the
        // winner's order. Released automatically on commit/rollback; no schema change needed.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
        const open = await this.findOpenOrder(tx, workspaceId, domain.id);
        if (open?.status === 'PAID' || open?.status === 'PARTIALLY_REFUNDED') {
          throw new ConflictException(
            'This domain already has a Done for You order in progress.',
          );
        }
        if (open) return { order: open, resumed: true };
        // The fast path saw no order, so product/customer were prepared; if the order vanished
        // between the two reads (cancelled) prepare lazily is unnecessary: fall back to a retry.
        if (!prepared) throw new ConflictException('Please retry the order.');
        const created = await tx.orders.create({
          data: {
            user_id: userId,
            customer_email: prepared.email,
            product_id: prepared.productId,
            product_type: 'ONE_OFF',
            domain_id: domain.id,
            domain_name: domain.name,
            quantity: 1,
            amount_minor: this.amountMinor,
            currency: 'GBP',
            status: 'PENDING',
            workspace_id: workspaceId,
            provider: this.provider.code,
            metadata: { scope } as unknown as Prisma.InputJsonValue,
          },
        });
        return { order: created, resumed: false };
      });
    };

    let claimed: { order: OrderRow; resumed: boolean };
    try {
      claimed = await claim();
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // A unique constraint raced us: the other writer's order is the one to resume.
      const winner = await this.findOpenOrder(
        this.prisma,
        workspaceId,
        domain.id,
      );
      if (winner?.status !== 'PENDING') throw error;
      claimed = { order: winner, resumed: true };
    }

    await this.auditOrder(
      'done_for_you.order_created',
      claimed.order.id,
      userId,
      {
        after: {
          resumed: claimed.resumed,
          domainId: domain.id,
          platforms: scope.platforms,
        },
      },
    );
    if (claimed.resumed) {
      // An unpaid order for the same domain is resumed instead of duplicated. The customer has just
      // re-confirmed scope and authorisation, so the stored record is refreshed. Only the `scope`
      // key is merged (atomically), so keys written concurrently by the worker survive.
      await this.metadataWriter.mergeKey(
        claimed.order.id,
        'scope',
        scope as unknown as Record<string, unknown>,
      );
      return this.startCheckout(claimed.order, userId);
    }
    try {
      return await this.startCheckout(claimed.order, userId);
    } catch (error) {
      // Nothing was charged: do not leave an unpayable order behind.
      await this.prisma.orders.update({
        where: { id: claimed.order.id },
        data: { status: 'CANCELED' },
      });
      throw error;
    }
  }

  private findOpenOrder(
    db: Prisma.TransactionClient | PrismaService,
    workspaceId: string,
    domainId: string,
  ) {
    return db.orders.findFirst({
      where: {
        workspace_id: workspaceId,
        domain_id: domainId,
        OR: [
          { status: 'PENDING' },
          {
            status: 'PAID',
            OR: [
              { service_jobs: { is: null } },
              { service_jobs: { is: { status: { notIn: OPEN_JOB } } } },
            ],
          },
          // A partial refund must not free the domain while the job is still active.
          {
            status: 'PARTIALLY_REFUNDED',
            service_jobs: { is: { status: { notIn: OPEN_JOB } } },
          },
        ],
      },
      orderBy: { created_at: 'desc' },
    });
  }

  /** New Checkout Session for a still-unpaid order (the previous session is expired first). */
  async resumeCheckout(userId: string, workspaceId: string, orderId: string) {
    await this.entitlements.assertWorkspaceBillingPermission(
      userId,
      workspaceId,
    );
    const order = await this.requireOrder(workspaceId, orderId);
    if (order.status !== 'PENDING') {
      throw new ConflictException('This order is not waiting for payment.');
    }
    return this.startCheckout(order, userId);
  }

  async cancelPending(userId: string, workspaceId: string, orderId: string) {
    await this.entitlements.assertWorkspaceBillingPermission(
      userId,
      workspaceId,
    );
    const order = await this.requireOrder(workspaceId, orderId);
    const result = await this.prisma.orders.updateMany({
      where: { id: order.id, status: 'PENDING' },
      data: { status: 'CANCELED' },
    });
    if (result.count === 0) {
      throw new ConflictException('Only an unpaid order can be cancelled.');
    }
    await this.auditOrder('done_for_you.order_cancelled', order.id, userId, {
      before: { status: 'PENDING' },
      after: { status: 'CANCELED' },
    });
    if (order.provider_checkout_id) {
      await this.provider
        .expireCheckoutSession({ sessionId: order.provider_checkout_id })
        .catch(() => undefined);
    }
    return this.getOrder(userId, workspaceId, orderId);
  }

  /** The customer supplies non-secret hand-over details; credentials must never be entered here. */
  async updateJobDetails(
    userId: string,
    workspaceId: string,
    orderId: string,
    input: { dnsHost?: string; customerNotes?: string },
  ) {
    await this.entitlements.assertWorkspaceBillingPermission(
      userId,
      workspaceId,
    );
    const order = await this.requireOrder(workspaceId, orderId);
    const job = await this.prisma.service_jobs.findUnique({
      where: { order_id: order.id },
      select: { id: true, status: true },
    });
    if (!job) {
      throw new ConflictException(
        'Hand-over details can be added once your payment is confirmed.',
      );
    }
    if (OPEN_JOB.includes(job.status)) {
      throw new ConflictException(
        job.status === 'DONE'
          ? 'This job is completed, so hand-over details can no longer be changed. Contact us if something needs fixing.'
          : 'This job was cancelled, so hand-over details can no longer be changed.',
      );
    }
    await this.prisma.service_jobs.update({
      where: { id: job.id },
      data: {
        ...(input.dnsHost !== undefined ? { dns_host: input.dnsHost } : {}),
        ...(input.customerNotes !== undefined
          ? { customer_notes: input.customerNotes }
          : {}),
      },
    });
    // The customer just responded: the wait for them starts again, so slow staff follow-up is never
    // counted against them by the stale-job policy.
    if (isWaitingStatus(job.status)) {
      await this.jobs.recordWaiting(order.id, job.status, new Date());
    }
    await this.auditOrder('done_for_you.details_updated', order.id, userId, {
      after: {
        fields: [
          ...(input.dnsHost !== undefined ? ['dnsHost'] : []),
          ...(input.customerNotes !== undefined ? ['customerNotes'] : []),
        ],
      },
    });
    return this.getOrder(userId, workspaceId, orderId);
  }

  /** Workspace OWNER confirms the fixes proposed by the team in `agreedFixes`. */
  async approveAgreedFixes(
    userId: string,
    workspaceId: string,
    orderId: string,
    client: { ip?: string | null; userAgent?: string | null } = {},
  ) {
    await this.entitlements.assertWorkspaceBillingPermission(
      userId,
      workspaceId,
    );
    const order = await this.requireOrder(workspaceId, orderId);
    const job = await this.prisma.service_jobs.findUnique({
      where: { order_id: order.id },
      select: { id: true, status: true },
    });
    if (!job) {
      throw new ConflictException(
        'Agreed fixes can be approved once your payment is confirmed.',
      );
    }
    if (OPEN_JOB.includes(job.status)) {
      throw new ConflictException(
        job.status === 'DONE'
          ? 'This job is already completed.'
          : 'This job was cancelled.',
      );
    }
    const meta = metadataOf(order.metadata);
    const agreedFixes = Array.isArray(meta.agreedFixes)
      ? (meta.agreedFixes as string[])
      : [];
    if (agreedFixes.length === 0) {
      throw new ConflictException(
        'There are no agreed fixes recorded for this order yet.',
      );
    }
    if (!fixesApprovalFromMetadata(meta, agreedFixes)) {
      const record: DfyFixesApprovalRecord = {
        approvedAt: new Date().toISOString(),
        approvedByUserId: userId,
        fixesSnapshot: [...agreedFixes],
      };
      await this.metadataWriter.setKey(order.id, 'fixesApproval', record);
      // The previous approval (if staff changed the fixes since) is kept in the audit trail.
      await this.auditOrder('done_for_you.fixes_approved', order.id, userId, {
        before: meta.fixesApproval ?? null,
        after: {
          ...record,
          userAgent: client.userAgent?.slice(0, 200) ?? null,
        },
        ip: client.ip ?? null,
      });
    }
    return this.getOrder(userId, workspaceId, orderId);
  }

  /** Newest first, at most 100 per page; pass `before` (the last item's createdAt) for the next page. */
  async listOrders(userId: string, workspaceId: string, before?: Date) {
    await this.entitlements.assertWorkspaceBillingView(userId, workspaceId);
    const rows = await this.prisma.orders.findMany({
      where: {
        workspace_id: workspaceId,
        ...(before ? { created_at: { lt: before } } : {}),
      },
      orderBy: { created_at: 'desc' },
      take: 100,
      include: { service_jobs: { select: { status: true } } },
    });
    return rows.map((o) => this.summaryView(o, o.service_jobs?.status ?? null));
  }

  private followUpView(meta: Record<string, unknown>) {
    const f = followUpFromMetadata(meta);
    return f
      ? {
          status: f.status,
          dueAt: f.dueAt,
          completedAt: f.completedAt,
          afterScore: f.afterScore,
          followUpScore: f.followUpScore,
          regressed: f.regressed,
        }
      : null;
  }

  async getOrder(userId: string, workspaceId: string, orderId: string) {
    await this.entitlements.assertWorkspaceBillingView(userId, workspaceId);
    const order = await this.prisma.orders.findFirst({
      where: { id: orderId, workspace_id: workspaceId },
      include: {
        payments: { orderBy: { created_at: 'desc' } },
        service_jobs: {
          include: {
            scans_service_jobs_before_scan_idToscans: true,
            scans_service_jobs_after_scan_idToscans: true,
            fix_plans: {
              include: { fix_plan_steps: { orderBy: { step_order: 'asc' } } },
            },
          },
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found.');
    const job = order.service_jobs;
    const meta = metadataOf(order.metadata);
    const scanView = (
      s:
        | {
            id: string;
            score_total: number | null;
            grade: string | null;
            completed_at: Date | null;
          }
        | null
        | undefined,
    ) =>
      s
        ? {
            id: s.id,
            score: s.score_total,
            grade: s.grade,
            completedAt: s.completed_at?.toISOString() ?? null,
          }
        : null;
    return {
      ...this.summaryView(order, job?.status ?? null),
      job: job
        ? {
            status: job.status,
            startedAt: job.started_at?.toISOString() ?? null,
            completedAt: job.completed_at?.toISOString() ?? null,
            dnsHost: job.dns_host,
            customerNotes: job.customer_notes,
            teamNotes: job.team_notes,
          }
        : null,
      beforeScan: scanView(job?.scans_service_jobs_before_scan_idToscans),
      afterScan: scanView(job?.scans_service_jobs_after_scan_idToscans),
      agreedFixes: Array.isArray(meta.agreedFixes)
        ? (meta.agreedFixes as string[])
        : [],
      agreedFixesApproval: fixesApprovalFromMetadata(
        meta,
        Array.isArray(meta.agreedFixes) ? (meta.agreedFixes as string[]) : [],
      ),
      platforms: scopeFromMetadata(meta)?.platforms ?? [],
      otherPlatformName: scopeFromMetadata(meta)?.otherPlatformName ?? null,
      // The order stays payable after a decline; this lets the UI say the last attempt failed.
      lastPaymentFailed:
        order.status === 'PENDING' && order.payments[0]?.status === 'FAILED',
      authorisedAt: scopeFromMetadata(meta)?.authorisation.acceptedAt ?? null,
      followUp: this.followUpView(meta),
      fixPlanSteps: (job?.fix_plans?.fix_plan_steps ?? []).map((s) => s.title),
      completionReport:
        job?.status === 'DONE'
          ? ((meta.completionReport as CompletionReport | undefined) ?? null)
          : null,
      payments: order.payments.map((p) => ({
        id: p.id,
        amountMinor: p.amount_minor,
        currency: p.currency,
        status: p.status,
        kind: p.method === 'refund' ? 'REFUND' : 'PAYMENT',
        receiptUrl: p.receipt_url,
        createdAt: p.created_at.toISOString(),
      })),
    };
  }

  /**
   * Sync-on-return: the customer came back from Checkout with a session id. The session is read
   * from Stripe (never client state), must belong to this exact order and workspace and be paid,
   * and is then applied through the same idempotent markPaid as the webhook. Safe to repeat and
   * safe to race the webhook (one PAID order, one payment row, one job).
   */
  async confirmCheckout(
    userId: string,
    workspaceId: string,
    orderId: string,
    sessionId: string,
  ) {
    await this.entitlements.assertWorkspaceBillingPermission(
      userId,
      workspaceId,
    );
    const order = await this.requireOrder(workspaceId, orderId);
    if (!this.stripe) {
      throw new ServiceUnavailableException('Stripe is not configured.');
    }
    if (order.stripe_session_id && order.stripe_session_id !== sessionId) {
      throw new ForbiddenException(
        'This checkout session does not belong to this order.',
      );
    }
    let session: Stripe.Checkout.Session;
    try {
      session = await this.stripe.checkout.sessions.retrieve(sessionId, {
        expand: ['payment_intent.latest_charge'],
      });
    } catch (error) {
      if (error instanceof Stripe.errors.StripeInvalidRequestError) {
        throw new BadRequestException('Unknown checkout session.');
      }
      throw error;
    }
    if (
      session.mode !== 'payment' ||
      session.metadata?.orderId !== orderId ||
      session.metadata?.workspaceId !== workspaceId ||
      session.metadata?.product !== 'DONE_FOR_YOU'
    ) {
      throw new ForbiddenException(
        'This checkout session does not belong to this order.',
      );
    }
    if (session.payment_status === 'paid') {
      const outcome = await this.markPaid(
        paidCheckoutInputFromSession(session, `confirm:${session.id}`),
      );
      if (!outcome.handled && outcome.reason === 'amount mismatch') {
        throw new ConflictException(
          'Your payment was received but could not be matched to this order automatically. Our team has been alerted and will contact you; you do not need to pay again.',
        );
      }
    }
    return this.getOrder(userId, workspaceId, orderId);
  }

  /**
   * Platform staff: settle an order that is still unpaid in our database. The session is re-read
   * from Stripe and must belong to this order and be paid, then the normal `markPaid` path runs
   * (amount and currency checks, one payment row, one job). Staff cannot mark anything paid that
   * Stripe does not report as paid. Used when the webhook has not arrived.
   */
  async adminConfirmCheckout(actorUserId: string, orderId: string) {
    const order = await this.prisma.orders.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new NotFoundException('Order not found.');
    if (order.status !== 'PENDING' && order.status !== 'CANCELED') {
      throw new ConflictException(
        'Only a pending or cancelled order can be confirmed against Stripe.',
      );
    }
    const sessionId = order.stripe_session_id ?? order.provider_checkout_id;
    if (!sessionId || !this.stripe) {
      throw new ConflictException(
        this.stripe
          ? 'This order has no checkout session to confirm.'
          : 'Stripe is not configured.',
      );
    }
    const session = await this.stripe.checkout.sessions.retrieve(sessionId, {
      expand: ['payment_intent.latest_charge'],
    });
    if (
      session.mode !== 'payment' ||
      session.metadata?.orderId !== order.id ||
      session.metadata?.workspaceId !== order.workspace_id ||
      session.metadata?.product !== 'DONE_FOR_YOU'
    ) {
      throw new ForbiddenException(
        'This checkout session does not belong to this order.',
      );
    }
    await this.auditOrder(
      'done_for_you.admin_confirm_checkout',
      order.id,
      actorUserId,
      {
        after: { sessionId, stripePaymentStatus: session.payment_status },
      },
    );
    if (session.payment_status !== 'paid') {
      return {
        confirmed: false,
        reason: 'Stripe reports this session as not paid.',
      };
    }
    const outcome = await this.markPaid(
      paidCheckoutInputFromSession(session, `admin-confirm:${session.id}`),
    );
    return {
      confirmed: outcome.handled,
      reason: outcome.handled ? null : (outcome.reason ?? 'not applied'),
    };
  }

  // ----------------------------------------------------------------- webhooks

  /**
   * Called from the verified webhook and from confirmCheckout. Idempotent: replays, retries and two simultaneous
   * deliveries converge on one PAID order, one payment row and one service job.
   */
  async markPaid(input: PaidCheckoutInput): Promise<OrderOutcome> {
    const order = await this.prisma.orders.findUnique({
      where: { id: input.orderId },
    });
    if (order?.workspace_id !== input.workspaceId) {
      this.logger.warn(`Paid checkout for unknown order ${input.orderId}`);
      return { handled: false, reason: 'order not found' };
    }
    if (input.paymentStatus !== 'paid') {
      return { handled: false, reason: 'checkout not paid' };
    }
    if (
      input.amountTotal !== order.amount_minor ||
      input.currency?.toUpperCase() !== order.currency
    ) {
      this.logger.error(
        `Done for You payment amount mismatch order=${order.id}: needs manual reconciliation`,
      );
      await this.recordReconciliationAlert(order.id, {
        sessionId: input.sessionId,
        paymentIntentId: input.paymentIntentId,
        paidAmountMinor: input.amountTotal,
        paidCurrency: input.currency,
        expectedAmountMinor: order.amount_minor,
        expectedCurrency: order.currency,
      });
      return { handled: false, reason: 'amount mismatch' };
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.orders.updateMany({
          where: {
            id: order.id,
            status: { in: ['PENDING', 'FAILED', 'CANCELED'] },
          },
          data: {
            status: 'PAID',
            paid_at: new Date(),
            provider: 'STRIPE',
            provider_checkout_id: input.sessionId,
            stripe_session_id: input.sessionId,
            provider_payment_id: input.paymentIntentId,
            stripe_payment_intent_id: input.paymentIntentId,
          },
        });
        const firstPayment = claimed.count === 1;
        const duplicateIntent =
          !firstPayment &&
          input.paymentIntentId !== null &&
          order.provider_payment_id !== null &&
          order.provider_payment_id !== input.paymentIntentId;
        if (firstPayment || duplicateIntent) {
          if (duplicateIntent) {
            this.logger.error(
              `Second payment received for already-paid order ${order.id}: refund it in Stripe per policy`,
            );
          }
          await tx.payments.create({
            data: {
              order_id: order.id,
              stripe_event_id: input.eventId,
              provider: 'STRIPE',
              provider_event_id: input.eventId,
              amount_minor: order.amount_minor,
              currency: order.currency,
              status: 'SUCCEEDED',
              receipt_url: input.receiptUrl,
              provider_charge_id: input.chargeId ?? null,
            },
          });
        }
        const before = order.domain_id
          ? await tx.scans.findFirst({
              where: {
                domain_id: order.domain_id,
                status: { in: ['COMPLETE', 'PARTIAL'] },
              },
              orderBy: { completed_at: 'desc' },
              select: { id: true },
            })
          : null;
        const job = await tx.service_jobs.upsert({
          where: { order_id: order.id },
          create: {
            order_id: order.id,
            user_id: order.user_id,
            workspace_id: order.workspace_id,
            domain_id: order.domain_id,
            status: 'QUEUED',
            before_scan_id: before?.id ?? null,
          },
          update: {},
          select: { id: true },
        });
        if (firstPayment) {
          await this.auditOrder(
            'done_for_you.payment_confirmed',
            order.id,
            null,
            {
              before: { status: order.status },
              after: {
                status: 'PAID',
                amountMinor: order.amount_minor,
                currency: order.currency,
                jobId: job.id,
                eventId: input.eventId,
              },
            },
            tx,
          );
        } else if (duplicateIntent) {
          await this.auditOrder(
            'done_for_you.duplicate_payment',
            order.id,
            null,
            {
              after: {
                paymentIntentId: input.paymentIntentId,
                originalPaymentIntentId: order.provider_payment_id,
                action: 'REFUND_REQUIRED',
              },
            },
            tx,
          );
        }
      });
    } catch (error) {
      if (isUniqueViolation(error)) return { handled: true, reason: 'replay' };
      throw error;
    }
    // Same event key for the webhook and the sync-on-return path, so the customer gets one email.
    await this.jobs.enqueueStatusEmail(order.id, 'ORDER_RECEIVED', 'paid');
    return { handled: true };
  }

  /**
   * A customer was charged an amount that differs from the order. Staff must reconcile it by hand,
   * so it is written to the audit log (once per Checkout Session) where admins can find it, not
   * only to application logs.
   */
  private async recordReconciliationAlert(
    orderId: string,
    detail: Record<string, string | number | null>,
  ): Promise<void> {
    try {
      const existing = await this.prisma.audit_logs.findFirst({
        where: {
          action: 'done_for_you.payment_mismatch',
          entity_type: 'order',
          entity_id: orderId,
        },
        select: { id: true },
      });
      if (existing) return;
      await this.prisma.audit_logs.create({
        data: withAuditContext({
          action: 'done_for_you.payment_mismatch',
          entity_type: 'order',
          entity_id: orderId,
          after: detail,
        }),
      });
    } catch (error) {
      this.logger.error(
        `Could not record payment mismatch for order=${orderId}: ${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
  }

  /** After a refund committed: one email per distinct refunded total (replays collapse by key). */
  async notifyRefund(orderId: string, refundedMinor: number): Promise<void> {
    await this.jobs.enqueueStatusEmail(
      orderId,
      'REFUND_PROCESSED',
      `refunded-${refundedMinor}`,
    );
  }

  /** Marks the order cancelled only when the expired session is its current one. */
  async markCheckoutExpired(
    orderId: string,
    sessionId: string,
  ): Promise<OrderOutcome> {
    const result = await this.prisma.orders.updateMany({
      where: {
        id: orderId,
        status: 'PENDING',
        provider_checkout_id: sessionId,
      },
      data: { status: 'CANCELED' },
    });
    return result.count === 1
      ? { handled: true }
      : { handled: false, reason: 'session not current for order' };
  }

  /** A declined card is recorded as a FAILED payment; the order stays PENDING for a retry. */
  async recordPaymentFailure(input: {
    eventId: string;
    orderId: string;
    workspaceId: string;
    amountMinor: number;
    currency: string;
  }): Promise<OrderOutcome> {
    const order = await this.prisma.orders.findUnique({
      where: { id: input.orderId },
      select: { id: true, workspace_id: true, status: true },
    });
    if (
      order?.workspace_id !== input.workspaceId ||
      !['PENDING', 'FAILED'].includes(order.status)
    ) {
      return { handled: false, reason: 'no matching unpaid order' };
    }
    try {
      await this.prisma.payments.create({
        data: {
          order_id: order.id,
          stripe_event_id: input.eventId,
          provider: 'STRIPE',
          provider_event_id: input.eventId,
          amount_minor: input.amountMinor,
          currency: input.currency.toUpperCase(),
          status: 'FAILED',
        },
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    return { handled: true };
  }

  // ----------------------------------------------------------------- internals

  /** One audit row for an order event. No customer free text is stored, only field names and ids. */
  private async auditOrder(
    action: string,
    orderId: string,
    actorUserId: string | null,
    detail: { before?: unknown; after?: unknown; ip?: string | null },
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<void> {
    await db.audit_logs.create({
      data: withAuditContext({
        actor_user_id: actorUserId,
        actor_ip_hash: detail.ip
          ? hashIp(detail.ip, resolveIpHashSecret(this.config))
          : null,
        action,
        entity_type: 'order',
        entity_id: orderId,
        before: detail.before ?? {},
        after: detail.after ?? {},
      }),
    });
  }

  private async requireOrder(workspaceId: string, orderId: string) {
    const order = await this.prisma.orders.findFirst({
      where: { id: orderId, workspace_id: workspaceId },
    });
    if (!order) throw new NotFoundException('Order not found.');
    return order;
  }

  private async startCheckout(
    order: Prisma.ordersGetPayload<object>,
    userId: string,
  ) {
    if (!order.workspace_id) {
      throw new ConflictException('The order has no workspace.');
    }
    const customerId = await this.customers.getOrCreate(
      order.workspace_id,
      userId,
    );
    await this.retirePreviousSession(order);
    const { checkoutUrl, sessionId } =
      await this.provider.createOneTimeCheckout({
        orderId: order.id,
        workspaceId: order.workspace_id,
        customerId,
        purchaserUserId: userId,
        ...(order.provider_checkout_id
          ? { attemptKey: order.provider_checkout_id }
          : {}),
      });
    await this.prisma.orders.update({
      where: { id: order.id },
      data: {
        provider: this.provider.code,
        provider_checkout_id: sessionId,
        stripe_session_id: sessionId,
      },
    });
    return { orderId: order.id, checkoutUrl };
  }

  /**
   * Before a new Checkout Session is created, the previous one must be provably closed. If it was
   * already paid the order is settled instead (no second charge); if it cannot be expired the
   * retry is refused rather than leaving two payable sessions open.
   */
  private async retirePreviousSession(
    order: Prisma.ordersGetPayload<object>,
  ): Promise<void> {
    const previous = order.provider_checkout_id;
    if (!previous) return;
    if (!this.stripe) {
      await this.provider
        .expireCheckoutSession({ sessionId: previous })
        .catch(() => undefined);
      return;
    }
    try {
      const session = await this.stripe.checkout.sessions.retrieve(previous, {
        expand: ['payment_intent.latest_charge'],
      });
      if (session.payment_status === 'paid') {
        await this.markPaid(
          paidCheckoutInputFromSession(session, `confirm:${session.id}`),
        );
        throw new ConflictException(
          'This order has already been paid. Refresh the page to see it.',
        );
      }
      if (session.status === 'open') {
        await this.stripe.checkout.sessions.expire(previous);
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (error instanceof Stripe.errors.StripeInvalidRequestError) {
        // Unknown or already-expired session: nothing left to retire.
        return;
      }
      this.logger.error(
        `Could not retire previous checkout session for order=${order.id}: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      throw new ServiceUnavailableException(
        'We could not safely restart payment. Please try again in a moment.',
      );
    }
  }

  private summaryView(
    o: {
      id: string;
      status: OrderStatusDb;
      domain_id: string | null;
      domain_name: string | null;
      amount_minor: number;
      currency: string;
      created_at: Date;
      paid_at: Date | null;
    },
    jobStatus: JobStatusDb | null,
  ) {
    return {
      id: o.id,
      status: deriveOrderStatus(o.status, jobStatus),
      progress: deriveProgress(o.status, jobStatus),
      domainId: o.domain_id,
      domainName: o.domain_name,
      amountMinor: o.amount_minor,
      currency: o.currency,
      createdAt: o.created_at.toISOString(),
      paidAt: o.paid_at?.toISOString() ?? null,
    };
  }
}
