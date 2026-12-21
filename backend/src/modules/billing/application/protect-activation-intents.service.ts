import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { withAuditContext } from '../../../common/audit/with-audit-context';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { ProtectActivationRegistry } from './protect-activation.registry';

export type ActivationIntentStatus =
  | 'AWAITING_PAYMENT'
  | 'ACTIVATING'
  | 'ACTIVATED'
  | 'ACTIVATION_FAILED'
  | 'CANCELED'
  | 'EXPIRED';

/** Statuses of the one intent per workspace that is still being worked on. */
export const OPEN_INTENT_STATUSES: ActivationIntentStatus[] = [
  'AWAITING_PAYMENT',
  'ACTIVATING',
  'ACTIVATION_FAILED',
];

/** How long an unpaid intent is remembered. A paid one is never expired. */
export const INTENT_TTL_MS = 24 * 60 * 60 * 1000;
/** A crashed activation can be re-claimed after this long. */
export const ACTIVATION_LEASE_MS = 2 * 60 * 1000;
/** A just-activated intent stays visible this long so the return page can say so. */
const RECENT_ACTIVATED_MS = 15 * 60 * 1000;

const SUBSCRIPTION_LIVE_FOR_ACTIVATION = ['ACTIVE', 'TRIALING'];
const SUBSCRIPTION_ENDED = ['CANCELED', 'INCOMPLETE_EXPIRED'];

type IntentRow = Prisma.protect_activation_intentsGetPayload<{
  include: { domains: { select: { name: true } } };
}>;

export interface ActivationIntentView {
  id: string;
  status: ActivationIntentStatus;
  domainId: string;
  domainName: string;
  baseQuantity: number;
  targetQuantity: number;
  /** True once the provider-confirmed quantity covers the intent (payment succeeded). */
  paid: boolean;
  failureCode: string | null;
  retryable: boolean;
  expiresAt: string;
  activatedAt: string | null;
}

export interface FulfilOptions {
  /** Manual retry: also re-claims a non-retryable ACTIVATION_FAILED intent. */
  force?: boolean;
  /** Manual retry by an OWNER: the activation then runs as this user. */
  actorUserId?: string;
}

export interface AwaitingPlan {
  intentId: string;
  domainId: string;
  existing: boolean;
}

/** Maps an enable failure to a stable, customer-safe code (never the raw error message). */
function classifyFailure(error: unknown): { code: string; retryable: boolean } {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    const code =
      typeof body === 'object' && body !== null && 'code' in body
        ? String(body.code)
        : null;
    const status = error.getStatus();
    if (code === 'NO_PROTECTED_CAPACITY') return { code, retryable: false };
    if (code === 'DOMAIN_NOT_ELIGIBLE') return { code, retryable: false };
    if (status === 402)
      return { code: code ?? 'PROTECT_REQUIRED', retryable: false };
    if (status === 403) return { code: 'NOT_ALLOWED', retryable: false };
    if (status === 404) return { code: 'DOMAIN_NOT_FOUND', retryable: false };
    if (status === 409) return { code: code ?? 'CONFLICT', retryable: false };
    if (status === 400)
      return { code: 'DOMAIN_NOT_ELIGIBLE', retryable: false };
  }
  return { code: 'ACTIVATION_ERROR', retryable: true };
}

/**
 * Remembers which domain the owner picked for an extra paid Protect slot and switches it on once
 * the payment provider has confirmed the payment.
 *
 * Trust model: the intent is created by the server (OWNER, domain revalidated) before the owner is
 * sent to pay. "Paid" is never taken from the browser or from an event payload: it is the
 * provider-synced subscription quantity (domain_count) reaching target_quantity while the
 * subscription is ACTIVE/TRIALING. Activation goes through the normal monitoring enable (all
 * verification, ownership and slot checks run again) and is safe to call repeatedly: the claim is
 * one atomic UPDATE, so a webhook, a browser return and a retry racing each other activate once.
 */
@Injectable()
export class ProtectActivationIntentsService {
  private readonly logger = new Logger(ProtectActivationIntentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly activation: ProtectActivationRegistry,
  ) {}

  /** The domain must be a live, verified domain of this workspace. */
  async assertEligibleDomain(
    workspaceId: string,
    domainId: string,
  ): Promise<void> {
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
      throw new ConflictException(
        'The domain must be verified and belong to this workspace to be protected.',
      );
    }
  }

  /**
   * Before asking the provider for a payment link: validates the domain and decides whether a new
   * intent or the existing unpaid one is used. Returns null when the domain is already protected.
   * A paid-but-not-yet-active intent blocks a second request (finish or retry that one first).
   */
  async planAwaitingPayment(
    workspaceId: string,
    subscriptionId: string,
    domainId: string,
  ): Promise<AwaitingPlan | null> {
    await this.assertEligibleDomain(workspaceId, domainId);
    const alreadyProtected = await this.prisma.monitoring_domains.findFirst({
      where: {
        domain_id: domainId,
        active: true,
        subscription_id: subscriptionId,
      },
      select: { id: true },
    });
    if (alreadyProtected) return null;
    const open = await this.prisma.protect_activation_intents.findFirst({
      where: {
        workspace_id: workspaceId,
        status: { in: OPEN_INTENT_STATUSES },
      },
      select: { id: true, status: true },
    });
    if (open?.status === 'ACTIVATING') {
      throw new ConflictException(
        'A previous extra protected domain is being switched on. Please wait a moment and try again.',
      );
    }
    if (open?.status === 'ACTIVATION_FAILED') {
      // The owner explicitly asks for a new slot, so the earlier failed request is superseded.
      // Its slot stays paid for and can be used by selecting a domain from the list.
      await this.prisma.protect_activation_intents.updateMany({
        where: { id: open.id, status: 'ACTIVATION_FAILED' },
        data: {
          status: 'CANCELED',
          failure_code: 'SUPERSEDED',
          updated_at: new Date(),
        },
      });
      return { intentId: randomUUID(), domainId, existing: false };
    }
    return {
      intentId: open?.id ?? randomUUID(),
      domainId,
      existing: Boolean(open),
    };
  }

  /** After the provider returned REQUIRES_PAYMENT: stores (or re-targets) the unpaid intent. */
  async saveAwaitingPayment(input: {
    plan: AwaitingPlan;
    workspaceId: string;
    subscriptionId: string;
    userId: string;
    baseQuantity: number;
    targetQuantity: number;
  }): Promise<string> {
    const { plan } = input;
    const expiresAt = new Date(Date.now() + INTENT_TTL_MS);
    const data = {
      subscription_id: input.subscriptionId,
      domain_id: plan.domainId,
      requested_by_user_id: input.userId,
      base_quantity: input.baseQuantity,
      target_quantity: input.targetQuantity,
      status: 'AWAITING_PAYMENT',
      failure_code: null,
      retryable: false,
      expires_at: expiresAt,
      updated_at: new Date(),
    };
    try {
      if (plan.existing) {
        const res = await this.prisma.protect_activation_intents.updateMany({
          where: { id: plan.intentId, status: 'AWAITING_PAYMENT' },
          data,
        });
        if (res.count === 1) return plan.intentId;
        throw new ConflictException(
          'The pending protected-domain request changed. Please try again.',
        );
      }
      await this.prisma.protect_activation_intents.create({
        data: {
          id: plan.intentId,
          workspace_id: input.workspaceId,
          ...data,
        },
      });
      return plan.intentId;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Another protected-domain request is already in progress for this workspace.',
        );
      }
      throw error;
    }
  }

  /**
   * The workspace's open intent, or one activated in the last few minutes (so the return page can
   * report success). Unpaid intents past their expiry are retired here, lazily.
   */
  async getCurrent(workspaceId: string): Promise<ActivationIntentView | null> {
    const row = await this.prisma.protect_activation_intents.findFirst({
      where: {
        workspace_id: workspaceId,
        OR: [
          { status: { in: OPEN_INTENT_STATUSES } },
          {
            status: 'ACTIVATED',
            activated_at: { gte: new Date(Date.now() - RECENT_ACTIVATED_MS) },
          },
        ],
      },
      orderBy: { created_at: 'desc' },
      include: { domains: { select: { name: true } } },
    });
    if (!row) return null;
    const paid = await this.isPaid(row);
    if (
      row.status === 'AWAITING_PAYMENT' &&
      !paid &&
      row.expires_at.getTime() < Date.now()
    ) {
      await this.prisma.protect_activation_intents.updateMany({
        where: { id: row.id, status: 'AWAITING_PAYMENT' },
        data: { status: 'EXPIRED', updated_at: new Date() },
      });
      return null;
    }
    return this.toView(row, paid);
  }

  /** Workspace-scoped read for confirm/retry. 404 for anything outside the workspace. */
  async requireIntent(workspaceId: string, intentId: string) {
    const row = await this.prisma.protect_activation_intents.findFirst({
      where: { id: intentId, workspace_id: workspaceId },
      include: { domains: { select: { name: true } } },
    });
    if (!row) throw new NotFoundException('Protection request not found.');
    return row;
  }

  /** One intent (any status) of this workspace, as the customer-facing view. */
  async getView(
    workspaceId: string,
    intentId: string,
  ): Promise<ActivationIntentView> {
    const row = await this.requireIntent(workspaceId, intentId);
    return this.toView(row, await this.isPaid(row));
  }

  /**
   * Cancels an unpaid AWAITING_PAYMENT intent so the customer can clear the banner after backing
   * out of Stripe. Never cancels a paid, activating, or activated intent.
   */
  async cancel(
    workspaceId: string,
    intentId: string,
    userId: string,
  ): Promise<ActivationIntentView> {
    const row = await this.requireIntent(workspaceId, intentId);
    if (row.status === 'CANCELED' || row.status === 'EXPIRED') {
      return this.toView(row, false);
    }
    if (row.status !== 'AWAITING_PAYMENT') {
      throw new ConflictException(
        'Only an unpaid protection request can be canceled.',
      );
    }
    if (await this.isPaid(row)) {
      throw new ConflictException(
        'Payment has already been received for this request.',
      );
    }
    const updated = await this.prisma.protect_activation_intents.updateMany({
      where: {
        id: row.id,
        workspace_id: workspaceId,
        status: 'AWAITING_PAYMENT',
      },
      data: { status: 'CANCELED', updated_at: new Date() },
    });
    if (updated.count > 0) {
      await this.audit(userId, 'billing.protect_intent_canceled', row.id, {
        workspaceId,
        domainId: row.domain_id,
      });
    }
    return this.getView(workspaceId, intentId);
  }

  /** Change the domain of an open, not-yet-activating intent (revalidated, no extra charge). */
  async retarget(
    workspaceId: string,
    intentId: string,
    domainId: string,
  ): Promise<void> {
    await this.assertEligibleDomain(workspaceId, domainId);
    const res = await this.prisma.protect_activation_intents.updateMany({
      where: {
        id: intentId,
        workspace_id: workspaceId,
        status: { in: ['AWAITING_PAYMENT', 'ACTIVATION_FAILED'] },
      },
      data: {
        domain_id: domainId,
        failure_code: null,
        updated_at: new Date(),
      },
    });
    if (res.count !== 1) {
      throw new ConflictException(
        'This protection request can no longer be changed.',
      );
    }
  }

  /**
   * Called after every provider-state sync (webhook, browser return, retry). Safe to call any
   * number of times and concurrently. Never throws: an activation problem must not fail the
   * webhook that recorded the payment.
   */
  async fulfilForSubscription(
    subscriptionId: string,
    options: FulfilOptions = {},
  ): Promise<ActivationIntentView | null> {
    try {
      return await this.fulfil(subscriptionId, options);
    } catch (error) {
      this.logger.warn(
        `Activation intent fulfilment failed subscription=${subscriptionId}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return null;
    }
  }

  private async fulfil(
    subscriptionId: string,
    options: FulfilOptions,
  ): Promise<ActivationIntentView | null> {
    const sub = await this.prisma.subscriptions.findUnique({
      where: { id: subscriptionId },
      select: {
        id: true,
        workspace_id: true,
        status: true,
        domain_count: true,
      },
    });
    if (!sub) return null;
    const intent = await this.prisma.protect_activation_intents.findFirst({
      where: {
        workspace_id: sub.workspace_id,
        subscription_id: sub.id,
        status: { in: OPEN_INTENT_STATUSES },
      },
      include: { domains: { select: { name: true } } },
    });
    if (!intent) return null;

    if (SUBSCRIPTION_ENDED.includes(sub.status)) {
      await this.prisma.protect_activation_intents.updateMany({
        where: { id: intent.id, status: { in: OPEN_INTENT_STATUSES } },
        data: {
          status: 'CANCELED',
          failure_code: 'SUBSCRIPTION_ENDED',
          updated_at: new Date(),
        },
      });
      return null;
    }
    const paid = sub.domain_count >= intent.target_quantity;
    if (!paid || !SUBSCRIPTION_LIVE_FOR_ACTIVATION.includes(sub.status)) {
      // Not paid (or not currently entitled): grant nothing, remember the intent.
      return this.toView(intent, paid);
    }
    const port = this.activation.get();
    if (!port) return this.toView(intent, true); // e.g. worker process: monitoring not loaded

    const now = new Date();
    const claim = await this.prisma.protect_activation_intents.updateMany({
      where: {
        id: intent.id,
        OR: [
          { status: 'AWAITING_PAYMENT' },
          { status: 'ACTIVATING', lease_until: { lt: now } },
          { status: 'ACTIVATION_FAILED', retryable: true },
          ...(options.force ? [{ status: 'ACTIVATION_FAILED' }] : []),
        ],
      },
      data: {
        status: 'ACTIVATING',
        lease_until: new Date(now.getTime() + ACTIVATION_LEASE_MS),
        attempts: { increment: 1 },
        ...(options.actorUserId
          ? { requested_by_user_id: options.actorUserId }
          : {}),
        updated_at: now,
      },
    });
    if (claim.count !== 1) {
      // Someone else is activating, or it already finished: report current state.
      return this.reload(intent.id);
    }
    const claimed = await this.requireIntent(sub.workspace_id, intent.id);
    try {
      await port.enableProtection(
        claimed.domain_id,
        claimed.requested_by_user_id,
      );
    } catch (error) {
      const { code, retryable } = classifyFailure(error);
      this.logger.warn(
        `Protect activation failed intent=${intent.id} domain=${claimed.domain_id} code=${code}`,
      );
      await this.prisma.protect_activation_intents.updateMany({
        where: { id: intent.id, status: 'ACTIVATING' },
        data: {
          status: 'ACTIVATION_FAILED',
          failure_code: code,
          retryable,
          lease_until: null,
          updated_at: new Date(),
        },
      });
      await this.audit(
        claimed.requested_by_user_id,
        'billing.protect_intent_failed',
        intent.id,
        {
          domainId: claimed.domain_id,
          code,
          retryable,
        },
      );
      return this.reload(intent.id);
    }
    await this.prisma.protect_activation_intents.updateMany({
      where: { id: intent.id, status: 'ACTIVATING' },
      data: {
        status: 'ACTIVATED',
        failure_code: null,
        retryable: false,
        lease_until: null,
        activated_at: new Date(),
        updated_at: new Date(),
      },
    });
    await this.audit(
      claimed.requested_by_user_id,
      'billing.protect_intent_activated',
      intent.id,
      {
        domainId: claimed.domain_id,
        quantity: claimed.target_quantity,
      },
    );
    return this.reload(intent.id);
  }

  private async reload(intentId: string): Promise<ActivationIntentView | null> {
    const row = await this.prisma.protect_activation_intents.findUnique({
      where: { id: intentId },
      include: { domains: { select: { name: true } } },
    });
    return row ? this.toView(row, await this.isPaid(row)) : null;
  }

  private async isPaid(row: IntentRow): Promise<boolean> {
    if (row.status !== 'AWAITING_PAYMENT') {
      return row.status !== 'CANCELED' && row.status !== 'EXPIRED';
    }
    const sub = await this.prisma.subscriptions.findUnique({
      where: { id: row.subscription_id },
      select: { domain_count: true },
    });
    return Boolean(sub && sub.domain_count >= row.target_quantity);
  }

  private toView(row: IntentRow, paid: boolean): ActivationIntentView {
    return {
      id: row.id,
      status: row.status as ActivationIntentStatus,
      domainId: row.domain_id,
      domainName: row.domains.name,
      baseQuantity: row.base_quantity,
      targetQuantity: row.target_quantity,
      paid,
      failureCode: row.failure_code,
      retryable: row.retryable,
      expiresAt: row.expires_at.toISOString(),
      activatedAt: row.activated_at?.toISOString() ?? null,
    };
  }

  private async audit(
    userId: string,
    action: string,
    intentId: string,
    after: Record<string, unknown>,
  ): Promise<void> {
    await this.prisma.audit_logs
      .create({
        data: withAuditContext({
          actor_user_id: userId,
          action,
          entity_type: 'protect_activation_intent',
          entity_id: intentId,
          after: after as Prisma.InputJsonValue,
        }),
      })
      .catch((e: unknown) =>
        this.logger.warn(
          `Could not write audit entry ${action}: ${e instanceof Error ? e.message : 'unknown'}`,
        ),
      );
  }
}
