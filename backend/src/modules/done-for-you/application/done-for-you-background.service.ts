import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  EMAIL_PROVIDER,
  EmailProvider,
} from '../../../infrastructure/email/email-provider.interface';
import type {
  DoneForYouEmailKind,
  DoneForYouSweepPayload,
  RunDoneForYouFollowUpPayload,
  SendDoneForYouEmailPayload,
} from '../../../infrastructure/queue/queue.types';
import { ScanOrchestratorService } from '../../scanner/application/scan-orchestrator.service';
import { buildDfyEmail } from '../domain/dfy-emails';
import {
  evaluateFollowUp,
  followUpFromMetadata,
} from '../domain/dfy-follow-up';
import {
  evaluateStale,
  isWaitingStatus,
  waitingSince,
  type StaleAction,
} from '../domain/dfy-stale';
import { OrderMetadataWriter } from './order-metadata.writer';
import { withAuditContext } from '../../../common/audit/with-audit-context';

const MARKER_MAX_AGE_MS = 7 * 24 * 3_600_000;
/** Give the normal queue path time before the sweep steps in, and never reach back far. */
const ORDER_RECEIVED_RECOVERY_MIN_MS = 15 * 60_000;
const ORDER_RECEIVED_RECOVERY_MAX_MS = 24 * 3_600_000;

function metadataOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Worker side: executes Done for You emails and follow-up scans. Idempotent and retry-safe. */
@Injectable()
export class DoneForYouBackgroundService {
  private readonly logger = new Logger(DoneForYouBackgroundService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly metadata: OrderMetadataWriter,
    private readonly scanner: ScanOrchestratorService,
    @Inject(EMAIL_PROVIDER) private readonly email: EmailProvider,
  ) {}

  private orderUrl(orderId: string): string {
    const base = this.config
      .get<string>('APP_PUBLIC_URL', 'http://localhost:3001')
      .replace(/\/+$/, '');
    return `${base}/dashboard/orders/${orderId}`;
  }

  /** Sends one status email unless it is stale, already sent for this occurrence, or not due. */
  async sendStatusEmail(
    payload: SendDoneForYouEmailPayload,
  ): Promise<{ outcome: string }> {
    const order = await this.prisma.orders.findUnique({
      where: { id: payload.orderId },
      include: { service_jobs: { select: { status: true } } },
    });
    if (!order) return { outcome: 'skipped_order_missing' };
    if (!order.customer_email) return { outcome: 'skipped_no_recipient' };

    const jobStatus = order.service_jobs?.status ?? null;
    if (payload.kind === 'ORDER_RECEIVED') {
      if (order.status !== 'PAID') return { outcome: 'skipped_not_paid' };
    } else if (
      payload.kind === 'STALE_REMINDER_1' ||
      payload.kind === 'STALE_REMINDER_2'
    ) {
      if (!jobStatus || !isWaitingStatus(jobStatus)) {
        return { outcome: 'skipped_status_changed' };
      }
    } else if (payload.kind === 'CLOSED_INACTIVE') {
      if (jobStatus !== 'CANCELED')
        return { outcome: 'skipped_status_changed' };
    } else if (
      payload.kind !== 'FOLLOW_UP_RESULT' &&
      jobStatus !== payload.kind
    ) {
      // The job moved on before this ran (for example AWAITING_ACCESS then IN_PROGRESS).
      return { outcome: 'skipped_status_changed' };
    }
    return this.deliver(order, payload.kind, payload.eventKey);
  }

  private async deliver(
    order: {
      id: string;
      customer_email: string;
      domain_name: string | null;
      metadata: unknown;
    },
    kind: DoneForYouEmailKind,
    eventKey: string,
    followUp?: Parameters<typeof buildDfyEmail>[0]['followUp'],
  ): Promise<{ outcome: string }> {
    const sent = metadataOf(metadataOf(order.metadata).notifications)[kind];
    if (sent && metadataOf(sent).key === eventKey) {
      return { outcome: 'skipped_already_sent' };
    }
    const mail = buildDfyEmail({
      kind,
      domain: order.domain_name ?? 'your domain',
      orderUrl: this.orderUrl(order.id),
      followUp,
    });
    const delivery = await this.email.sendEmail({
      to: order.customer_email,
      subject: mail.subject,
      textBody: mail.textBody,
      correlationId: `dfy-${order.id}-${kind}`,
    });
    if (!delivery.accepted || delivery.status === 'NOT_CONFIGURED') {
      this.logger.warn(
        `Done for You ${kind} email for order=${order.id} was not accepted`,
      );
      throw new Error('Done for You email delivery failed');
    }
    await this.metadata.mergeKey(order.id, 'notifications', {
      [kind]: { key: eventKey, sentAt: new Date().toISOString() },
    });
    return { outcome: 'sent' };
  }

  /** Runs the one verification scan for a completed job, records it, and emails the result. */
  async runFollowUp(
    payload: RunDoneForYouFollowUpPayload,
  ): Promise<{ outcome: string }> {
    const job = await this.prisma.service_jobs.findUnique({
      where: { id: payload.jobId },
      include: {
        orders: true,
        domains: true,
        scans_service_jobs_after_scan_idToscans: {
          select: { score_total: true },
        },
      },
    });
    if (!job) return { outcome: 'skipped_job_missing' };
    if (job.status !== 'DONE') return { outcome: 'skipped_not_done' };
    const orderId = job.order_id;
    const state = followUpFromMetadata(metadataOf(job.orders.metadata));
    if (state && (state.status === 'COMPLETE' || state.status === 'SKIPPED')) {
      return { outcome: 'skipped_already_handled' };
    }
    if (job.orders.status === 'REFUNDED') {
      await this.metadata.mergeKey(orderId, 'followUp', {
        status: 'SKIPPED',
        reason: 'order refunded',
      });
      return { outcome: 'skipped_refunded' };
    }
    const domain = job.domains;
    if (!domain || domain.deleted_at !== null || domain.verified_at === null) {
      await this.metadata.mergeKey(orderId, 'followUp', {
        status: 'SKIPPED',
        reason: 'domain removed or unverified',
      });
      return { outcome: 'skipped_domain_unavailable' };
    }
    const afterScore =
      job.scans_service_jobs_after_scan_idToscans?.score_total ?? null;

    // A previous attempt may have finished the scan before it could record the result.
    let scanId = state?.scanId ?? null;
    let followUpScore: number | null = null;
    let haveResult = false;
    if (scanId) {
      const prior = await this.prisma.scans.findUnique({
        where: { id: scanId },
        select: { status: true, score_total: true },
      });
      if (
        prior &&
        (prior.status === 'COMPLETE' || prior.status === 'PARTIAL')
      ) {
        followUpScore = prior.score_total;
        haveResult = true;
      }
    }
    if (!haveResult) {
      const startedAt = new Date();
      const scan = await this.prisma.scans.create({
        data: {
          user_id: job.user_id,
          domain_id: domain.id,
          normalized_domain: domain.name,
          source: 'API',
          status: 'RUNNING',
          started_at: startedAt,
        },
      });
      scanId = scan.id;
      await this.metadata.mergeKey(orderId, 'followUp', {
        status: 'RUNNING',
        scanId,
      });
      const outcome = await this.scanner.runScan({
        scanId: scan.id,
        domain: domain.name,
        domainId: domain.id,
        expectedStartedAt: startedAt,
      });
      if (!outcome.committed)
        throw new Error('Follow-up scan was not committed');
      followUpScore = outcome.scores.scoreTotal;
    }

    const evaluation = evaluateFollowUp(afterScore, followUpScore);
    await this.metadata.mergeKey(orderId, 'followUp', {
      status: followUpScore === null ? 'FAILED' : 'COMPLETE',
      scanId,
      completedAt: new Date().toISOString(),
      afterScore,
      followUpScore,
      regressed: evaluation.regressed,
      reason: followUpScore === null ? 'scan produced no score' : null,
    });
    if (evaluation.regressed) {
      this.logger.warn(
        `Done for You follow-up scan regressed job=${job.id} delta=${evaluation.delta}`,
      );
    }
    const order = await this.prisma.orders.findUniqueOrThrow({
      where: { id: orderId },
    });
    if (order.customer_email) {
      await this.deliver(order, 'FOLLOW_UP_RESULT', 'follow-up', {
        afterScore,
        followUpScore,
        regressed: evaluation.regressed,
      });
    }
    return {
      outcome:
        followUpScore === null ? 'follow_up_no_score' : 'follow_up_complete',
    };
  }

  /** Called when retries are exhausted so the job does not look scheduled forever. */
  async markFollowUpFailed(jobId: string, reason: string): Promise<void> {
    const job = await this.prisma.service_jobs.findUnique({
      where: { id: jobId },
      select: { order_id: true },
    });
    if (job) {
      await this.metadata.mergeKey(job.order_id, 'followUp', {
        status: 'FAILED',
        reason: reason.slice(0, 200),
      });
    }
  }

  /**
   * Hourly sweep. Each step is independent and idempotent (sent emails are keyed, the close is
   * a conditional update), so overlapping or repeated runs cannot double-send or double-close.
   */
  async runSweep(
    payload: DoneForYouSweepPayload,
    now: Date = new Date(),
  ): Promise<{
    outcome: string;
    retried: number;
    recovered: number;
    reminded: number;
    closed: number;
    failed: number;
  }> {
    const counts = {
      retried: 0,
      recovered: 0,
      reminded: 0,
      closed: 0,
      failed: 0,
    };
    const batch = Math.max(1, Math.min(payload.batchSize, 500));
    await this.step(counts, () => this.retryMarkedEmails(batch, now, counts));
    await this.step(counts, () =>
      this.recoverOrderReceived(batch, now, counts),
    );
    await this.step(counts, () => this.applyStalePolicy(batch, now, counts));
    return {
      outcome: counts.failed ? 'completed_with_failures' : 'completed',
      ...counts,
    };
  }

  /** A failing step must not stop the others; the next hourly run retries it. */
  private async step(
    counts: { failed: number },
    fn: () => Promise<void>,
  ): Promise<void> {
    try {
      await fn();
    } catch (error) {
      counts.failed += 1;
      this.logger.error(
        `Done for You sweep step failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  private async send(
    orderId: string,
    kind: DoneForYouEmailKind,
    eventKey: string,
    now: Date,
  ): Promise<{ outcome: string }> {
    return this.sendStatusEmail({
      orderId,
      kind,
      eventKey,
      correlationId: `dfy-sweep-${orderId}-${kind}`,
      idempotencyKey: `dfy-email-${orderId}-${kind}-${eventKey}`,
      requestedAt: now.toISOString(),
    });
  }

  /** Re-sends emails whose enqueue failed (marker written by the API). */
  private async retryMarkedEmails(
    batch: number,
    now: Date,
    counts: { retried: number; failed: number },
  ): Promise<void> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM orders
      WHERE EXISTS (
        SELECT 1 FROM jsonb_each(metadata -> 'emailRetry') e
        WHERE e.value <> 'null'::jsonb)
      ORDER BY updated_at ASC
      LIMIT ${batch}`;
    for (const { id } of rows) {
      const order = await this.prisma.orders.findUnique({
        where: { id },
        select: { metadata: true },
      });
      const marks = metadataOf(metadataOf(order?.metadata).emailRetry);
      for (const [kind, raw] of Object.entries(marks)) {
        const mark = metadataOf(raw);
        if (typeof mark.eventKey !== 'string') continue;
        const failedAt = new Date(String(mark.failedAt));
        const expired =
          Number.isNaN(failedAt.getTime()) ||
          now.getTime() - failedAt.getTime() > MARKER_MAX_AGE_MS;
        try {
          if (!expired) {
            const res = await this.send(
              id,
              kind as DoneForYouEmailKind,
              mark.eventKey,
              now,
            );
            this.logger.log(
              `Done for You sweep retried ${kind} order=${id} outcome=${res.outcome}`,
            );
          }
          // Sent, or no longer applicable, or too old to send: stop retrying.
          await this.metadata.mergeKey(id, 'emailRetry', { [kind]: null });
          counts.retried += 1;
        } catch (error) {
          counts.failed += 1;
          this.logger.warn(
            `Done for You sweep could not retry ${kind} order=${id}: ${error instanceof Error ? error.message : 'unknown'}`,
          );
        }
      }
    }
  }

  /**
   * Covers a crash between the payment commit and the enqueue, where no marker exists. Limited to
   * recent orders so deploying this never mails historic customers.
   */
  private async recoverOrderReceived(
    batch: number,
    now: Date,
    counts: { recovered: number; failed: number },
  ): Promise<void> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT o.id FROM orders o
      JOIN service_jobs j ON j.order_id = o.id
      WHERE o.status = 'PAID'
        AND o.paid_at BETWEEN ${new Date(now.getTime() - ORDER_RECEIVED_RECOVERY_MAX_MS)}
                          AND ${new Date(now.getTime() - ORDER_RECEIVED_RECOVERY_MIN_MS)}
        AND COALESCE(o.metadata -> 'notifications' -> 'ORDER_RECEIVED', 'null'::jsonb) = 'null'::jsonb
        AND COALESCE(o.metadata -> 'emailRetry' -> 'ORDER_RECEIVED', 'null'::jsonb) = 'null'::jsonb
      ORDER BY o.paid_at ASC
      LIMIT ${batch}`;
    for (const { id } of rows) {
      try {
        await this.send(id, 'ORDER_RECEIVED', 'paid', now);
        counts.recovered += 1;
      } catch (error) {
        counts.failed += 1;
        this.logger.warn(
          `Done for You sweep could not send ORDER_RECEIVED order=${id}: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
    }
  }

  /** Reminds at 5 and 10 days and closes at 30 days of waiting on the customer. */
  private async applyStalePolicy(
    batch: number,
    now: Date,
    counts: { reminded: number; closed: number; failed: number },
  ): Promise<void> {
    const jobs = await this.prisma.service_jobs.findMany({
      where: {
        status: { in: ['AWAITING_ACCESS', 'AWAITING_CUSTOMER'] },
        orders: { status: { in: ['PAID', 'PARTIALLY_REFUNDED'] } },
      },
      include: { orders: { select: { metadata: true } } },
      orderBy: { updated_at: 'asc' },
      take: batch,
    });
    for (const job of jobs) {
      const meta = metadataOf(job.orders.metadata);
      const since = waitingSince(meta, job.status, job.updated_at);
      const action = evaluateStale(job.status, since, now);
      if (!action) continue;
      try {
        await this.applyStaleAction(job, action, since, now, counts);
      } catch (error) {
        counts.failed += 1;
        this.logger.warn(
          `Done for You stale action ${action} failed job=${job.id}: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
    }
  }

  private async applyStaleAction(
    job: { id: string; order_id: string; status: string },
    action: StaleAction,
    since: Date,
    now: Date,
    counts: { reminded: number; closed: number },
  ): Promise<void> {
    // Reminder keys include the wait start so a later, separate wait is reminded afresh.
    const eventKey = `waiting-${since.getTime()}`;
    if (action === 'CLOSE') {
      const closed = await this.prisma.$transaction(async (tx) => {
        const res = await tx.service_jobs.updateMany({
          where: {
            id: job.id,
            status: { in: ['AWAITING_ACCESS', 'AWAITING_CUSTOMER'] },
          },
          data: { status: 'CANCELED' },
        });
        if (res.count === 0) return false;
        await tx.audit_logs.create({
          data: withAuditContext({
            actor_user_id: null,
            action: 'done_for_you.job_auto_closed',
            entity_type: 'service_job',
            entity_id: job.id,
            before: { status: job.status },
            after: { status: 'CANCELED', reason: 'inactive 30 days' },
          }),
        });
        return true;
      });
      if (!closed) return;
      counts.closed += 1;
      this.logger.log(`Done for You job auto-closed job=${job.id}`);
      // Marker first so a failed send below is retried by the next sweep.
      await this.metadata.mergeKey(job.order_id, 'emailRetry', {
        CLOSED_INACTIVE: { eventKey: 'closed', failedAt: now.toISOString() },
      });
      await this.send(job.order_id, 'CLOSED_INACTIVE', 'closed', now);
      await this.metadata.mergeKey(job.order_id, 'emailRetry', {
        CLOSED_INACTIVE: null,
      });
      return;
    }
    const kind =
      action === 'REMINDER_1' ? 'STALE_REMINDER_1' : 'STALE_REMINDER_2';
    const res = await this.send(job.order_id, kind, eventKey, now);
    if (res.outcome === 'sent') counts.reminded += 1;
  }
}
