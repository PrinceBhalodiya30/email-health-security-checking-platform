import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, Optional } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  EMAIL_PROVIDER,
  EmailProvider,
} from '../../infrastructure/email/email-provider.interface';
import {
  DEFAULT_WORKER_CONCURRENCY,
  NOTIFICATION_JOBS,
  NOTIFICATIONS_QUEUE,
} from '../../infrastructure/queue/queue.constants';
import {
  SendAlertEmailPayload,
  SendAlertWebhookPayload,
  SendWeeklySummaryPayload,
  SendWorkspaceInvitationPayload,
} from '../../infrastructure/queue/queue.types';
import { NotificationsService } from '../../modules/notifications/application/notifications.service';
import { WebhookChannelService } from '../../modules/notifications/application/webhook-channel.service';

@Processor(NOTIFICATIONS_QUEUE, {
  concurrency: DEFAULT_WORKER_CONCURRENCY,
})
export class NotificationsProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationsProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(EMAIL_PROVIDER)
    private readonly emailProvider: EmailProvider,
    @Optional()
    private readonly webhookChannels?: WebhookChannelService,
    @Optional()
    private readonly notifications?: NotificationsService,
  ) {
    super();
  }

  async process(
    job: Job<
      | SendAlertEmailPayload
      | SendAlertWebhookPayload
      | SendWeeklySummaryPayload
      | SendWorkspaceInvitationPayload
    >,
  ): Promise<{ outcome: string; sent?: number }> {
    if (job.name === NOTIFICATION_JOBS.SEND_ALERT_WEBHOOK) {
      return this.sendAlertWebhook(job as Job<SendAlertWebhookPayload>);
    }

    if (job.name === NOTIFICATION_JOBS.RECOVER_PENDING) {
      if (!this.notifications) {
        throw new UnrecoverableError('Notification service unavailable');
      }
      const r = await this.notifications.recoverPendingNotifications();
      return { outcome: 'recovery_complete', sent: r.requeued };
    }

    if (job.name === NOTIFICATION_JOBS.SEND_WORKSPACE_INVITATION) {
      const payload = job.data as SendWorkspaceInvitationPayload;
      if (!payload.invitationId || !payload.email || !payload.inviteUrl) {
        throw new UnrecoverableError('Invalid workspace invitation payload');
      }
      const invitation = await this.prisma.workspace_invitations.findUnique({
        where: { id: payload.invitationId },
      });
      if (!invitation || invitation.status !== 'PENDING') {
        return { outcome: 'skipped_invitation_not_pending' };
      }
      const delivery = await this.emailProvider.sendEmail({
        to: payload.email,
        subject: 'You have been invited to a DomainPulse workspace',
        textBody: [
          'You have been invited to join a DomainPulse workspace.',
          '',
          `Role: ${payload.role}`,
          `Accept invitation: ${payload.inviteUrl}`,
          '',
          'This invitation expires in 7 days and can only be used once.',
        ].join('\n'),
        correlationId: payload.correlationId,
      });
      if (!delivery.accepted || delivery.status === 'NOT_CONFIGURED') {
        this.logger.warn(
          `Workspace invitation ${payload.invitationId} email delivery failed`,
        );
        throw new Error('Workspace invitation email delivery failed');
      }
      return { outcome: 'workspace_invitation_sent' };
    }
    if (job.name === NOTIFICATION_JOBS.SEND_WEEKLY_SUMMARY) {
      const payload = job.data as SendWeeklySummaryPayload;
      if (!payload.batchSize) {
        throw new UnrecoverableError('Invalid weekly summary payload');
      }
      const sent = await this.sendWeeklySummaries(payload.batchSize);
      return { outcome: 'weekly_summary_complete', sent };
    }
    if (job.name !== NOTIFICATION_JOBS.SEND_ALERT_EMAIL) {
      throw new UnrecoverableError(`Unknown notification job: ${job.name}`);
    }

    const {
      notificationLogId,
      alertId,
      email,
      subject,
      textBody,
      correlationId,
    } = job.data as SendAlertEmailPayload;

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
    });

    if (!delivery.accepted || delivery.status === 'NOT_CONFIGURED') {
      const errMsg =
        delivery.status === 'NOT_CONFIGURED'
          ? 'Email provider is NOT_CONFIGURED'
          : 'Email delivery failed';
      await this.prisma.notification_logs.update({
        where: { id: notificationLogId },
        data: {
          status:
            delivery.status === 'FAILED' &&
            (job.opts.attempts ?? 1) > job.attemptsMade + 1
              ? 'QUEUED'
              : 'FAILED',
          error: errMsg,
        },
      });
      if (
        delivery.status === 'FAILED' &&
        (job.opts.attempts ?? 1) > job.attemptsMade + 1
      ) {
        throw new Error(errMsg);
      }
      await this.prisma.alerts.updateMany({
        where: { id: alertId, status: 'PENDING' },
        data: { status: 'FAILED' },
      });
      this.logger.warn(
        `Notification log=${notificationLogId} failed: ${errMsg}`,
      );
      return { outcome: 'failed' };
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
    await this.prisma.alerts.updateMany({
      where: { id: alertId, status: 'PENDING' },
      data: { status: 'SENT', sent_at: now },
    });

    return { outcome: 'sent' };
  }

  private async sendAlertWebhook(
    job: Job<SendAlertWebhookPayload>,
  ): Promise<{ outcome: string }> {
    const { notificationLogId, channel, encryptedUrl, text } = job.data;
    if (
      !notificationLogId ||
      (channel !== 'SLACK' && channel !== 'TEAMS') ||
      !encryptedUrl ||
      !text
    ) {
      throw new UnrecoverableError('Invalid webhook notification payload');
    }
    if (!this.webhookChannels) {
      throw new Error('Webhook delivery service is unavailable');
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

    try {
      await this.webhookChannels.send(channel, encryptedUrl, text);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Webhook delivery failed';
      const hasAttemptsRemaining =
        (job.opts.attempts ?? 1) > job.attemptsMade + 1;
      await this.prisma.notification_logs.update({
        where: { id: notificationLogId },
        data: {
          status: hasAttemptsRemaining ? 'QUEUED' : 'FAILED',
          error: message,
        },
      });
      this.logger.warn(
        `Webhook notification log=${notificationLogId} ${hasAttemptsRemaining ? 'will retry' : 'failed'}: ${message}`,
      );
      throw error;
    }

    await this.prisma.notification_logs.update({
      where: { id: notificationLogId },
      data: { status: 'SENT', sent_at: new Date(), error: null },
    });
    return { outcome: 'sent' };
  }

  private async sendWeeklySummaries(batchSize: number): Promise<number> {
    const preferences = await this.prisma.notification_preferences.findMany({
      where: { weekly_summary: true, email_enabled: true },
      take: batchSize,
      include: {
        users: {
          include: {
            domains: {
              where: { deleted_at: null },
              include: {
                alerts: {
                  where: { lifecycle_status: 'OPEN' },
                  select: { id: true },
                },
              },
            },
          },
        },
      },
    });

    // Idempotency: BullMQ schedulers fire immediately when (re)registered, e.g.
    // after a Redis flush, so never send a second summary inside the window.
    const recent = await this.prisma.notification_logs.findMany({
      where: {
        template: 'notification.weekly-summary',
        status: { in: ['QUEUED', 'SENT', 'DELIVERED'] },
        created_at: { gt: new Date(Date.now() - 6 * 24 * 3_600_000) },
        user_id: { in: preferences.map((p) => p.user_id) },
      },
      select: { user_id: true },
    });
    const recentlySummarised = new Set(recent.map((r) => r.user_id));

    let sent = 0;
    for (const preference of preferences) {
      const user = preference.users;
      if (user.deleted_at || recentlySummarised.has(user.id)) {
        continue;
      }
      const domainLines =
        user.domains.length === 0
          ? ['No monitored domains are currently managed.']
          : user.domains.map((domain) => {
              const score =
                typeof domain.current_score === 'number'
                  ? `${domain.current_score}/100`
                  : 'Not yet scored';
              const grade = domain.current_grade ?? '—';
              const unread = domain.alerts.length;
              return `- ${domain.name}: score ${score}, grade ${grade}, unread alerts ${unread}, DMARC volume/pass rate unavailable`;
            });
      const subject = 'DomainPulse weekly security summary';
      const textBody = [
        'DomainPulse weekly security summary',
        '',
        ...domainLines,
        '',
        'DMARC aggregate volume and pass rate are unavailable because DMARC aggregate report processing is not enabled.',
      ].join('\n');

      const log = await this.prisma.notification_logs.create({
        data: {
          user_id: user.id,
          alert_id: null,
          channel: 'EMAIL',
          email: user.email,
          template: 'notification.weekly-summary',
          subject,
          status: 'QUEUED',
        },
      });
      try {
        const delivery = await this.emailProvider.sendEmail({
          to: user.email,
          subject,
          textBody,
          correlationId: log.id,
        });
        if (!delivery.accepted || delivery.status === 'NOT_CONFIGURED') {
          await this.prisma.notification_logs.update({
            where: { id: log.id },
            data: {
              status: 'FAILED',
              error:
                delivery.status === 'NOT_CONFIGURED'
                  ? 'Email provider is NOT_CONFIGURED'
                  : 'Email delivery failed',
            },
          });
          continue;
        }
        await this.prisma.notification_logs.update({
          where: { id: log.id },
          data: {
            status: 'SENT',
            provider_message_id: delivery.providerMessageId,
            sent_at: new Date(),
            error: null,
          },
        });
        sent++;
      } catch (error) {
        await this.prisma.notification_logs.update({
          where: { id: log.id },
          data: {
            status: 'FAILED',
            error:
              error instanceof Error
                ? error.message
                : 'Weekly summary delivery failed',
          },
        });
      }
    }
    return sent;
  }
}
