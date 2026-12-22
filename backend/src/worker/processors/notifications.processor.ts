import { Processor } from '@nestjs/bullmq';
import { InstrumentedWorkerHost } from '../../infrastructure/queue/instrumented-worker-host';
import { Inject, Logger, Optional } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  EMAIL_PROVIDER,
  EmailProvider,
} from '../../infrastructure/email/email-provider.interface';
import { withJobTimeout } from '../../infrastructure/queue/job-timeout';
import {
  DEFAULT_JOB_TIMEOUT_MS,
  DEFAULT_WORKER_CONCURRENCY,
  NOTIFICATION_BATCH_JOB_TIMEOUT_MS,
  NOTIFICATION_JOBS,
  NOTIFICATIONS_QUEUE,
} from '../../infrastructure/queue/queue.constants';
import { TransientJobError } from '../../infrastructure/queue/queue-error.classifier';
import {
  BaseJobPayload,
  SendAlertEmailPayload,
  SendWeeklySummaryPayload,
  SendWorkspaceInvitationPayload,
} from '../../infrastructure/queue/queue.types';
import { WeeklySummaryService } from '../../modules/notifications/application/weekly-summary.service';
import { NotificationsService } from '../../modules/notifications/application/notifications.service';

type NotificationJob = Job<
  | SendAlertEmailPayload
  | SendWeeklySummaryPayload
  | SendWorkspaceInvitationPayload
>;

type NotificationJobResult = { outcome: string; sent?: number };

@Processor(NOTIFICATIONS_QUEUE, {
  concurrency: DEFAULT_WORKER_CONCURRENCY,
})
export class NotificationsProcessor extends InstrumentedWorkerHost<
  NotificationJob,
  NotificationJobResult
> {
  private readonly logger = new Logger(NotificationsProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(EMAIL_PROVIDER)
    private readonly emailProvider: EmailProvider,
    @Optional()
    private readonly notifications?: NotificationsService,
    @Optional()
    private readonly weeklySummary?: WeeklySummaryService,
  ) {
    super();
  }

  protected async runJob(job: NotificationJob): Promise<NotificationJobResult> {
    const base = job.data as Partial<BaseJobPayload> | undefined;
    if (!base?.correlationId || !base.idempotencyKey) {
      throw new UnrecoverableError(
        'Invalid notification job payload: correlationId and idempotencyKey are required',
      );
    }
    const isBatch =
      job.name === NOTIFICATION_JOBS.SEND_WEEKLY_SUMMARY ||
      job.name === NOTIFICATION_JOBS.RECOVER_PENDING;
    return withJobTimeout(
      this.handle(job),
      isBatch ? NOTIFICATION_BATCH_JOB_TIMEOUT_MS : DEFAULT_JOB_TIMEOUT_MS,
      `${job.name}#${job.id ?? 'n/a'}`,
    );
  }

  private async handle(job: NotificationJob): Promise<NotificationJobResult> {
    if (job.name === NOTIFICATION_JOBS.RECOVER_PENDING) {
      if (!this.notifications) {
        throw new UnrecoverableError('Notification service unavailable');
      }
      const r = await this.notifications.recoverPendingNotifications();
      return { outcome: 'recovery_complete', sent: r.requeued };
    }

    if (job.name === NOTIFICATION_JOBS.SEND_WORKSPACE_INVITATION) {
      return this.sendWorkspaceInvitation(
        job.data as SendWorkspaceInvitationPayload,
      );
    }
    if (job.name === NOTIFICATION_JOBS.SEND_WEEKLY_SUMMARY) {
      return this.sendWeeklySummary(job.data as SendWeeklySummaryPayload);
    }
    if (job.name !== NOTIFICATION_JOBS.SEND_ALERT_EMAIL) {
      throw new UnrecoverableError(`Unknown notification job: ${job.name}`);
    }

    return this.sendAlertEmail(job as Job<SendAlertEmailPayload>);
  }

  private async sendWorkspaceInvitation(
    payload: SendWorkspaceInvitationPayload,
  ): Promise<{ outcome: string }> {
    if (!payload.invitationId || !payload.email || !payload.inviteUrl) {
      throw new UnrecoverableError('Invalid workspace invitation payload');
    }
    const invitation = await this.prisma.workspace_invitations.findUnique({
      where: { id: payload.invitationId },
    });
    if (invitation?.status !== 'PENDING') {
      return { outcome: 'skipped_invitation_not_pending' };
    }
    const delivery = await this.emailProvider.sendEmail({
      to: payload.email,
      subject: 'You have been invited to a Sendora workspace',
      textBody: [
        'You have been invited to join a Sendora workspace.',
        '',
        `Role: ${payload.role}`,
        `Accept invitation: ${payload.inviteUrl}`,
        '',
        'This invitation expires in 7 days and can only be used once.',
      ].join('\n'),
      correlationId: payload.correlationId,
      idempotencyKey: `workspace-invite:${payload.invitationId}`,
    });
    if (delivery.status === 'NOT_CONFIGURED') {
      this.logger.warn(
        `Workspace invitation ${payload.invitationId} skipped: email provider is NOT_CONFIGURED`,
      );
      throw new UnrecoverableError('Email provider is NOT_CONFIGURED');
    }
    if (!delivery.accepted) {
      this.logger.warn(
        `Workspace invitation ${payload.invitationId} email delivery failed`,
      );
      throw new Error('Workspace invitation email delivery failed');
    }
    return { outcome: 'workspace_invitation_sent' };
  }

  private async sendWeeklySummary(
    payload: SendWeeklySummaryPayload,
  ): Promise<{ outcome: string; sent: number }> {
    if (!payload.batchSize) {
      throw new UnrecoverableError('Invalid weekly summary payload');
    }
    if (!this.weeklySummary) {
      throw new UnrecoverableError('Weekly summary service unavailable');
    }
    const sent = await this.weeklySummary.sendAll(payload.batchSize);
    return { outcome: 'weekly_summary_complete', sent };
  }

  private async sendAlertEmail(
    job: Job<SendAlertEmailPayload>,
  ): Promise<{ outcome: string }> {
    const {
      notificationLogId,
      alertId,
      email,
      subject,
      textBody,
      correlationId,
      idempotencyKey,
    } = job.data;

    if (!notificationLogId || !email || !subject) {
      throw new UnrecoverableError('Invalid notification job payload');
    }

    const existing = await this.prisma.notification_logs.findUnique({
      where: { id: notificationLogId },
    });
    if (
      !existing ||
      existing.status === 'SENT' ||
      existing.status === 'DELIVERED'
    ) {
      return { outcome: 'skipped_already_sent' };
    }

    const delivery = await this.emailProvider.sendEmail({
      to: email,
      subject,
      textBody,
      correlationId,
      idempotencyKey: idempotencyKey ?? `notify-${notificationLogId}`,
    });

    if (!delivery.accepted || delivery.status === 'NOT_CONFIGURED') {
      const errMsg =
        delivery.status === 'NOT_CONFIGURED'
          ? 'Email provider is NOT_CONFIGURED'
          : 'Email delivery failed';
      const retryable =
        delivery.status === 'FAILED' &&
        (job.opts.attempts ?? 1) > job.attemptsMade + 1;
      await this.prisma.notification_logs.update({
        where: { id: notificationLogId },
        data: { status: retryable ? 'QUEUED' : 'FAILED', error: errMsg },
      });
      if (retryable) {
        throw new TransientJobError(errMsg);
      }
      await this.refreshAlertStatus(alertId);
      this.logger.warn(
        `Notification log=${notificationLogId} failed: ${errMsg}`,
      );
      // Throw so BullMQ records the job as failed instead of completed.
      throw new UnrecoverableError(errMsg);
    }

    const now = new Date();
    await this.prisma.notification_logs.update({
      where: { id: notificationLogId },
      data: {
        status: 'SENT',
        provider_message_id: delivery.providerMessageId,
        sent_at: now,
        error: null,
      },
    });
    await this.refreshAlertStatus(alertId, now);

    return { outcome: 'sent' };
  }

  /**
   * An alert can have several recipients. Its status reflects the aggregate of
   * all its notification logs, not whichever delivery finished first: SENT as
   * soon as any recipient was reached, FAILED only when every recipient's
   * delivery is terminally failed (no log still QUEUED and none sent).
   * Only PENDING/FAILED alerts are touched, so SUPPRESSED stays terminal.
   */
  private async refreshAlertStatus(
    alertId: string,
    sentAt: Date = new Date(),
  ): Promise<void> {
    const logs = await this.prisma.notification_logs.findMany({
      where: { alert_id: alertId },
      select: { status: true },
    });
    const anySent = logs.some(
      (l) => l.status === 'SENT' || l.status === 'DELIVERED',
    );
    if (anySent) {
      await this.prisma.alerts.updateMany({
        where: { id: alertId, status: { in: ['PENDING', 'FAILED'] } },
        data: { status: 'SENT', sent_at: sentAt },
      });
      return;
    }
    const anyOpen = logs.some((l) => l.status === 'QUEUED');
    if (!anyOpen && logs.length > 0) {
      await this.prisma.alerts.updateMany({
        where: { id: alertId, status: 'PENDING' },
        data: { status: 'FAILED' },
      });
    }
  }
}
