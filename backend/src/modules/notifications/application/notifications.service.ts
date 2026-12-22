import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  NOTIFICATION_JOBS,
  NOTIFICATIONS_QUEUE,
} from '../../../infrastructure/queue/queue.constants';
import { SendAlertEmailPayload } from '../../../infrastructure/queue/queue.types';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import {
  ListAlertsQueryDto,
  UpdateNotificationPreferencesDto,
} from '../presentation/dto/notifications.dto';
import {
  EMAIL_PROVIDER,
  EmailProvider,
} from '../../../infrastructure/email/email-provider.interface';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { isProtectOnlyAlertType } from '../../billing/domain/entitlements';
import { buildJobPayload } from '../../../infrastructure/queue/job-payload';

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue: Queue<SendAlertEmailPayload>,
    // Required for injection: a module that forgot WorkspacesModule must fail at
    // boot, not silently run without workspace/role checks. (TS `?` is for unit tests only; no @Optional().)
    private readonly workspaceAccess?: WorkspaceAccessService,
    @Optional()
    @Inject(EMAIL_PROVIDER)
    private readonly emailProvider?: EmailProvider,
    // Required for injection: automated security alerts are a paid (Protect) capability.
    private readonly entitlements?: EntitlementsService,
  ) {}

  /**
   * Automated security/monitoring alerts are Protect-only; operational alerts (verification lost,
   * DNS-fix and connection workflow) stay on Free. Fails closed for Protect-only types.
   */
  private async isAlertDeliveryEntitled(alert: {
    type: string;
    domain_id: string | null;
  }): Promise<boolean> {
    if (!isProtectOnlyAlertType(alert.type)) return true;
    if (!this.entitlements) return false;
    if (!alert.domain_id) return false;
    const workspaceId = await this.entitlements.getWorkspaceIdForDomain(
      alert.domain_id,
    );
    if (!workspaceId) return false;
    return (
      await this.entitlements.canSendAutomatedAlerts(
        workspaceId,
        alert.domain_id,
      )
    ).allowed;
  }

  private async resolveAlertWhereScope(
    userId: string,
    requireWrite = false,
  ): Promise<Prisma.alertsWhereInput> {
    if (!this.workspaceAccess) {
      return { user_id: userId };
    }
    const workspaceId = await this.workspaceAccess.getActiveWorkspaceId(userId);
    if (!workspaceId) {
      if (requireWrite) {
        await this.workspaceAccess.ensurePersonalWorkspace(userId);
      }
      return { user_id: userId };
    }
    const membership = await this.workspaceAccess.assertMembership(
      userId,
      workspaceId,
    );
    if (requireWrite) {
      this.workspaceAccess.assertCanOperate(membership);
    }
    // The user's own domainless alerts belong to their PERSONAL workspace only;
    // a client workspace must show nothing but that client's domains.
    const isPersonal = membership.workspace?.workspace_type === 'PERSONAL';
    return {
      OR: [
        { domains: { workspace_id: workspaceId, deleted_at: null } },
        ...(isPersonal ? [{ domain_id: null, user_id: userId }] : []),
      ],
    };
  }

  private async isPersonalWorkspaceActive(userId: string): Promise<boolean> {
    if (!this.workspaceAccess) return true;
    const workspaceId = await this.workspaceAccess.getActiveWorkspaceId(userId);
    if (!workspaceId) return true;
    const membership = await this.workspaceAccess.assertMembership(
      userId,
      workspaceId,
    );
    return membership.workspace?.workspace_type === 'PERSONAL';
  }

  async listAlerts(userId: string, query: ListAlertsQueryDto) {
    const scopeWhere = await this.resolveAlertWhereScope(userId, false);
    const where: Prisma.alertsWhereInput = {
      ...scopeWhere,
      ...(query.domainId ? { domain_id: query.domainId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.lifecycleStatus
        ? { lifecycle_status: query.lifecycleStatus }
        : {}),
      ...(query.severity ? { severity: query.severity } : {}),
    };

    const skip = (query.page - 1) * query.limit;
    const [items, total, unreadCount] = await Promise.all([
      this.prisma.alerts.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.alerts.count({ where }),
      // "Unread" = still OPEN (not yet acknowledged/resolved/dismissed).
      this.prisma.alerts.count({
        where: {
          ...scopeWhere,
          ...(query.domainId ? { domain_id: query.domainId } : {}),
          lifecycle_status: 'OPEN',
        },
      }),
    ]);

    return {
      items: items.map((a) => ({
        id: a.id,
        userId: a.user_id,
        domainId: a.domain_id ?? null,
        monitoringDomainId: a.monitoring_domain_id,
        relatedScanId: a.related_scan_id ?? null,
        category: a.category ?? 'MONITORING',
        type: a.type,
        severity: a.severity,
        lifecycleStatus: a.lifecycle_status ?? 'OPEN',
        title: a.title,
        body: a.body,
        recommendedAction: a.recommended_action ?? null,
        status: a.status,
        sentAt: a.sent_at?.toISOString() ?? null,
        acknowledgedAt: a.acknowledged_at?.toISOString() ?? null,
        resolvedAt: a.resolved_at?.toISOString() ?? null,
        createdAt: a.created_at.toISOString(),
      })),
      total,
      unreadCount,
      page: query.page,
      limit: query.limit,
    };
  }

  /**
   * Lightweight unread badge count. "Unread" is defined exactly as in
   * listAlerts(): lifecycle_status OPEN within the caller's workspace scope.
   */
  async getUnreadCount(userId: string): Promise<{ unreadCount: number }> {
    const scopeWhere = await this.resolveAlertWhereScope(userId, false);
    const unreadCount = await this.prisma.alerts.count({
      where: { ...scopeWhere, lifecycle_status: 'OPEN' },
    });
    return { unreadCount };
  }

  /** Marks every unread (OPEN) alert in the caller's scope as read. */
  async markAllRead(userId: string, domainId?: string) {
    const scopeWhere = await this.resolveAlertWhereScope(userId, true);
    const now = new Date();
    const updated = await this.prisma.alerts.updateMany({
      where: {
        ...scopeWhere,
        ...(domainId ? { domain_id: domainId } : {}),
        lifecycle_status: 'OPEN',
      },
      data: {
        lifecycle_status: 'ACKNOWLEDGED',
        acknowledged_at: now,
        acknowledged_by_user_id: userId,
      },
    });
    return { updated: updated.count, acknowledgedAt: now.toISOString() };
  }

  async getAlert(userId: string, alertId: string) {
    const scopeWhere = await this.resolveAlertWhereScope(userId, false);
    const alert = await this.prisma.alerts.findFirst({
      where: { id: alertId, ...scopeWhere },
    });
    if (!alert) {
      throw new NotFoundException('Alert not found.');
    }

    return {
      id: alert.id,
      userId: alert.user_id,
      domainId: alert.domain_id ?? null,
      monitoringDomainId: alert.monitoring_domain_id,
      category: alert.category ?? 'MONITORING',
      type: alert.type,
      severity: alert.severity,
      lifecycleStatus: alert.lifecycle_status ?? 'OPEN',
      title: alert.title,
      body: alert.body,
      recommendedAction: alert.recommended_action ?? null,
      relatedScanId: alert.related_scan_id ?? null,
      payload: alert.payload,
      status: alert.status,
      sentAt: alert.sent_at?.toISOString() ?? null,
      acknowledgedAt: alert.acknowledged_at?.toISOString() ?? null,
      resolvedAt: alert.resolved_at?.toISOString() ?? null,
      createdAt: alert.created_at.toISOString(),
    };
  }

  async acknowledgeAlert(alertId: string, userId: string) {
    const scopeWhere = await this.resolveAlertWhereScope(userId, true);
    const now = new Date();
    const updated = await this.prisma.alerts.updateMany({
      where: { id: alertId, ...scopeWhere },
      data: {
        lifecycle_status: 'ACKNOWLEDGED',
        acknowledged_at: now,
        acknowledged_by_user_id: userId,
      },
    });
    if (updated.count === 0) {
      throw new NotFoundException('Alert not found.');
    }
    return {
      id: alertId,
      lifecycleStatus: 'ACKNOWLEDGED' as const,
      acknowledgedAt: now.toISOString(),
    };
  }

  async resolveAlert(alertId: string, userId: string) {
    const scopeWhere = await this.resolveAlertWhereScope(userId, true);
    const now = new Date();
    const updated = await this.prisma.alerts.updateMany({
      where: { id: alertId, ...scopeWhere },
      data: {
        lifecycle_status: 'RESOLVED',
        resolved_at: now,
        resolved_by_user_id: userId,
      },
    });
    if (updated.count === 0) {
      throw new NotFoundException('Alert not found.');
    }
    return {
      id: alertId,
      lifecycleStatus: 'RESOLVED' as const,
      resolvedAt: now.toISOString(),
    };
  }

  async suppressAlert(userId: string, alertId: string) {
    const scopeWhere = await this.resolveAlertWhereScope(userId, true);
    const now = new Date();
    const updated = await this.prisma.alerts.updateMany({
      where: { id: alertId, ...scopeWhere },
      data: {
        status: 'SUPPRESSED',
        lifecycle_status: 'DISMISSED',
        dismissed_at: now,
      },
    });
    if (updated.count === 0) {
      throw new NotFoundException('Alert not found.');
    }
    return {
      id: alertId,
      status: 'SUPPRESSED' as const,
      lifecycleStatus: 'DISMISSED' as const,
    };
  }

  async getPreferences(userId: string) {
    const pref = await this.prisma.notification_preferences.upsert({
      where: { user_id: userId },
      create: { user_id: userId },
      update: {},
    });

    return {
      emailEnabled: pref.email_enabled,
      criticalAlerts: pref.critical_alerts,
      warningAlerts: pref.warning_alerts,
      dailySummary: pref.daily_summary,
      weeklySummary: pref.weekly_summary,
    };
  }

  async updatePreferences(
    userId: string,
    dto: UpdateNotificationPreferencesDto,
  ) {
    const fields = this.buildPreferenceUpdateFields(dto);
    const pref = await this.prisma.notification_preferences.upsert({
      where: { user_id: userId },
      create: {
        user_id: userId,
        ...fields,
      },
      update: fields,
    });

    return {
      emailEnabled: pref.email_enabled,
      criticalAlerts: pref.critical_alerts,
      warningAlerts: pref.warning_alerts,
      dailySummary: pref.daily_summary,
      weeklySummary: pref.weekly_summary,
    };
  }

  async sendTestAlert(
    userId: string,
  ): Promise<{ sent: true; channel: 'EMAIL' }> {
    return this.sendTestEmail(userId);
  }

  /**
   * Sends a test email to the signed-in user's own address only. Success is
   * reported only when the provider actually accepted the message; a
   * NOT_CONFIGURED/DEV_NOOP provider is an error, never a fake "sent".
   */
  private async sendTestEmail(
    userId: string,
  ): Promise<{ sent: true; channel: 'EMAIL' }> {
    if (!this.emailProvider) {
      throw new ServiceUnavailableException('Email delivery is unavailable.');
    }
    const user = await this.prisma.users.findUnique({
      where: { id: userId },
      select: { id: true, email: true, deleted_at: true },
    });
    if (!user || user.deleted_at) {
      throw new NotFoundException('Notification owner not found.');
    }
    const subject = 'Sendora test alert';
    const log = await this.prisma.notification_logs.create({
      data: {
        user_id: userId,
        alert_id: null,
        channel: 'EMAIL',
        email: user.email,
        template: 'notification.test',
        subject,
        status: 'QUEUED',
      },
    });
    try {
      const delivery = await this.emailProvider.sendEmail({
        to: user.email,
        subject,
        textBody:
          'This is a test alert from Sendora. Email alerts are configured correctly for your account.',
        correlationId: log.id,
      });
      if (!delivery.accepted || delivery.status !== 'SENT') {
        let reason = 'Email provider did not accept the message.';
        if (delivery.status === 'NOT_CONFIGURED') {
          reason = 'Email provider is not configured.';
        } else if (delivery.status === 'DEV_NOOP') {
          reason =
            'Email provider is in development no-op mode; nothing was sent.';
        }
        await this.prisma.notification_logs.update({
          where: { id: log.id },
          data: { status: 'FAILED', error: reason },
        });
        throw new ServiceUnavailableException(`Test email failed: ${reason}`);
      }
      await this.prisma.notification_logs.update({
        where: { id: log.id },
        data: {
          status: 'SENT',
          sent_at: new Date(),
          provider_message_id: delivery.providerMessageId,
          error: null,
        },
      });
      return { sent: true, channel: 'EMAIL' };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        throw error;
      }
      const message =
        error instanceof Error ? error.message : 'Email delivery failed';
      await this.prisma.notification_logs.update({
        where: { id: log.id },
        data: { status: 'FAILED', error: message },
      });
      throw new ServiceUnavailableException('Test email failed to send.');
    }
  }

  async listDeliveryLogs(
    userId: string,
    pagination?: { page: number; limit: number },
  ) {
    const page = pagination?.page ?? 1;
    const limit = pagination?.limit ?? 20;
    // Scope to the active workspace through the alert's domain. Logs with no
    // alert (e.g. test emails) are the user's own and show in PERSONAL only.
    const alertScope = await this.resolveAlertWhereScope(userId, false);
    const personalOnly = await this.isPersonalWorkspaceActive(userId);
    const where: Prisma.notification_logsWhereInput = {
      user_id: userId,
      OR: [
        { alerts: alertScope },
        ...(personalOnly ? [{ alert_id: null }] : []),
      ],
    };
    const [logs, total] = await Promise.all([
      this.prisma.notification_logs.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.notification_logs.count({ where }),
    ]);

    return {
      items: logs.map((l) => ({
        id: l.id,
        alertId: l.alert_id,
        channel: l.channel,
        template: l.template,
        subject: l.subject,
        status: l.status,
        error: l.error,
        sentAt: l.sent_at?.toISOString() ?? null,
        createdAt: l.created_at.toISOString(),
      })),
      total,
      page,
      limit,
    };
  }

  /**
   * BullMQ producers share the worker's connection settings, so with Redis down
   * `queue.add` waits in the offline queue instead of failing. Bound it so an
   * outage leaves the persisted intent for the recovery sweep rather than
   * hanging the caller. Re-adding later is idempotent (deterministic jobId).
   */
  private async enqueueBounded(
    name: string,
    data: SendAlertEmailPayload,
    opts: { jobId: string },
    timeoutMs = 5_000,
  ): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.notificationsQueue.add(name, data, opts),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Queue unavailable (enqueue timed out)')),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Recipients of an alert.
   *
   * - Per-admin workspace alerts (payload.recipientScope === 'USER', raised by
   *   WorkspaceAlertsService) go to their own user_id only, so each admin gets
   *   exactly one email per event.
   * - Other alerts go to the owner plus the workspace OWNER/ADMIN members.
   * For workspace domains every recipient must still be a CURRENT member: a
   * removed member (the alert's user_id included) is never emailed.
   * Each recipient is still filtered by their own notification preferences.
   */
  private async resolveAlertRecipientIds(alert: {
    user_id: string | null;
    domain_id: string | null;
    payload?: unknown;
  }): Promise<string[]> {
    const ids = new Set<string>();
    let workspaceId: string | null = null;
    if (alert.user_id) {
      ids.add(alert.user_id);
    }
    if (alert.domain_id) {
      const domain = await this.prisma.domains.findUnique({
        where: { id: alert.domain_id },
        select: { user_id: true, workspace_id: true },
      });
      if (!alert.user_id && domain?.user_id) {
        ids.add(domain.user_id);
      }
      workspaceId = domain?.workspace_id ?? null;
    }
    const userScoped =
      !!alert.user_id &&
      typeof alert.payload === 'object' &&
      alert.payload !== null &&
      (alert.payload as { recipientScope?: unknown }).recipientScope === 'USER';
    if (workspaceId && this.prisma.workspace_memberships?.findMany) {
      if (!userScoped) {
        const admins = await this.prisma.workspace_memberships.findMany({
          where: {
            workspace_id: workspaceId,
            role: { in: ['OWNER', 'ADMIN'] },
          },
          select: { user_id: true },
        });
        for (const admin of admins) {
          ids.add(admin.user_id);
        }
      }
      const members = await this.prisma.workspace_memberships.findMany({
        where: { workspace_id: workspaceId, user_id: { in: [...ids] } },
        select: { user_id: true },
      });
      const current = new Set(members.map((m) => m.user_id));
      return [...ids].filter((id) => current.has(id));
    }
    return [...ids];
  }

  async dispatchAlertNotifications(alertId: string): Promise<number> {
    const alert = await this.prisma.alerts.findUnique({
      where: { id: alertId },
    });
    if (!alert || alert.status === 'SUPPRESSED') {
      return 0;
    }
    if (!(await this.isAlertDeliveryEntitled(alert))) {
      this.logger.log(
        `Alert ${alert.id} (${alert.type}) not delivered: workspace has no Protect entitlement`,
      );
      // Terminal outcome: a skipped alert must never be picked up by the orphan
      // sweep or delivered later (e.g. after an upgrade) as a stale alert.
      await this.markSkipped(alert.id);
      return 0;
    }
    const recipients = await this.resolveAlertRecipientIds(alert);
    const outcomes = await Promise.all(
      recipients.map((userId) => this.dispatchAlertEmailToUser(alert, userId)),
    );
    if (outcomes.every((o) => o === 'SKIPPED')) {
      // Every recipient is opted out / deleted / not a member: nothing will
      // ever be queued, so record that instead of leaving an eternal orphan.
      await this.markSkipped(alert.id);
    }
    return outcomes.filter((o) => o === 'ENQUEUED').length;
  }

  /** Records "intentionally not delivered" as the existing SUPPRESSED status. */
  private async markSkipped(alertId: string): Promise<void> {
    await this.prisma.alerts.updateMany({
      where: { id: alertId, status: 'PENDING' },
      data: { status: 'SUPPRESSED' },
    });
  }

  private async dispatchAlertEmailToUser(
    alert: NonNullable<
      Awaited<ReturnType<PrismaService['alerts']['findUnique']>>
    >,
    targetUserId: string,
  ): Promise<'ENQUEUED' | 'EXISTING' | 'SKIPPED' | 'FAILED' | 'NONE'> {
    const user = await this.prisma.users.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        email: true,
        deleted_at: true,
        notification_preferences: true,
      },
    });
    if (user?.deleted_at !== null) {
      return 'SKIPPED';
    }

    const isCritical =
      alert.severity === 'CRITICAL' || alert.severity === 'HIGH';
    const prefs = user.notification_preferences;
    const emailEnabled = prefs ? prefs.email_enabled : true;
    const categoryEnabled = isCritical
      ? (prefs?.critical_alerts ?? true)
      : (prefs?.warning_alerts ?? true);

    if (!emailEnabled || !categoryEnabled) {
      return 'SKIPPED';
    }

    const existing = await this.prisma.notification_logs.findFirst({
      where: { alert_id: alert.id, user_id: user.id, channel: 'EMAIL' },
    });
    if (existing) {
      return 'EXISTING';
    }

    // Persist notification log BEFORE enqueueing BullMQ delivery
    let log;
    try {
      log = await this.prisma.notification_logs.create({
        data: {
          user_id: user.id,
          alert_id: alert.id,
          channel: 'EMAIL',
          email: user.email,
          template: `alert.${alert.type.toLowerCase()}`,
          subject: `[${alert.severity}] ${alert.title}`,
          status: 'QUEUED',
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return 'EXISTING';
      }
      throw error;
    }

    const correlationId = randomUUID();
    try {
      await this.enqueueBounded(
        NOTIFICATION_JOBS.SEND_ALERT_EMAIL,
        {
          notificationLogId: log.id,
          alertId: alert.id,
          userId: user.id,
          email: user.email,
          subject: log.subject,
          textBody: this.buildPlainEnglishAlertEmail(alert),
          correlationId,
          idempotencyKey: `notify-${log.id}`,
          requestedAt: new Date().toISOString(),
        },
        { jobId: `notify-${log.id}` },
      );
      return 'ENQUEUED';
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Queue unavailable';
      this.logger.warn(`Failed to enqueue notification log=${log.id}: ${msg}`);
      return 'FAILED';
    }
  }

  /**
   * Recovery sweep for notification intents that were persisted (status
   * QUEUED) but never reached BullMQ, e.g. Redis was down at insertion time
   * or the API crashed between the DB write and queue.add().
   *
   * State model (no schema change): QUEUED + no BullMQ job = pending,
   * QUEUED + job present = queued/processing, SENT/DELIVERED = delivered,
   * FAILED = terminal. Jobs use a deterministic jobId, so re-adding is
   * idempotent and can never duplicate a delivery. Intents older than
   * maxAgeHours are marked FAILED so retries are bounded.
   */
  async recoverPendingNotifications(
    options: {
      minAgeMinutes?: number;
      maxAgeHours?: number;
      batchSize?: number;
    } = {},
  ): Promise<{ requeued: number; expired: number; skipped: number }> {
    const minAge = options.minAgeMinutes ?? 2;
    const maxAgeHours = options.maxAgeHours ?? 24;
    const now = Date.now();
    const logs = await this.prisma.notification_logs.findMany({
      where: {
        status: 'QUEUED',
        created_at: { lt: new Date(now - minAge * 60_000) },
      },
      orderBy: { created_at: 'asc' },
      take: options.batchSize ?? 100,
    });
    await this.dispatchUndeliveredAlerts(now, minAge);
    const outcomes = await Promise.all(
      logs.map((log) => this.recoverSinglePendingLog(log, now, maxAgeHours)),
    );
    const result = {
      requeued: outcomes.filter((o) => o === 'requeued').length,
      expired: outcomes.filter((o) => o === 'expired').length,
      skipped: outcomes.filter((o) => o === 'skipped').length,
    };
    if (result.requeued || result.expired) {
      this.logger.log(
        `Notification recovery: requeued=${result.requeued} expired=${result.expired} skipped=${result.skipped}`,
      );
    }
    return result;
  }

  private async recoverSinglePendingLog(
    log: Awaited<
      ReturnType<PrismaService['notification_logs']['findMany']>
    >[number],
    now: number,
    maxAgeHours: number,
  ): Promise<'requeued' | 'expired' | 'skipped'> {
    const expired = now - log.created_at.getTime() > maxAgeHours * 3_600_000;
    const jobId = `notify-${log.id}`;
    try {
      const existingJob = await this.notificationsQueue.getJob(jobId);
      if (existingJob || expired || !log.alert_id || !log.user_id) {
        if (expired) {
          await this.markExpired(log.id);
          return 'expired';
        }
        return 'skipped';
      }
      const outcome = await this.enqueueLogDelivery(log, jobId);
      return outcome === 'UNDELIVERABLE' ? 'expired' : 'requeued';
    } catch (error) {
      this.logger.warn(
        `Recovery could not enqueue log=${log.id}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return 'skipped';
    }
  }

  /**
   * Enqueues the delivery job for one persisted notification log. Returns
   * UNDELIVERABLE (after marking the log FAILED) when the alert or channel is
   * gone; throws when the queue is unavailable. Shared by the recovery sweep
   * and the admin retry so both use the same deterministic jobId.
   */
  private async enqueueLogDelivery(
    log: {
      id: string;
      alert_id: string | null;
      user_id: string | null;
      channel: string;
      email: string;
      subject: string;
    },
    jobId: string,
  ): Promise<'ENQUEUED' | 'UNDELIVERABLE'> {
    if (!log.alert_id || !log.user_id) {
      return 'UNDELIVERABLE';
    }
    const alert = await this.prisma.alerts.findUnique({
      where: { id: log.alert_id },
    });
    if (!alert || alert.status === 'SUPPRESSED') {
      await this.prisma.notification_logs.update({
        where: { id: log.id },
        data: { status: 'FAILED', error: 'Alert no longer deliverable' },
      });
      return 'UNDELIVERABLE';
    }
    await this.enqueueBounded(
      NOTIFICATION_JOBS.SEND_ALERT_EMAIL,
      buildJobPayload({
        notificationLogId: log.id,
        alertId: alert.id,
        userId: log.user_id,
        email: log.email,
        subject: log.subject,
        textBody: this.buildPlainEnglishAlertEmail(alert),
        idempotencyKey: jobId,
      }),
      { jobId },
    );
    return 'ENQUEUED';
  }

  /**
   * Admin retry of a FAILED delivery. Only FAILED logs are accepted. The old
   * (failed) BullMQ job is removed first because the deterministic jobId would
   * otherwise make `queue.add` a silent no-op. The log goes back to QUEUED and
   * the normal worker path updates it to SENT/FAILED.
   */
  async retryNotificationLog(
    logId: string,
  ): Promise<{ id: string; channel: string; status: 'QUEUED' }> {
    const log = await this.prisma.notification_logs.findUnique({
      where: { id: logId },
    });
    if (!log) {
      throw new NotFoundException('Notification log not found.');
    }
    if (log.status !== 'FAILED') {
      throw new ConflictException(
        `Only FAILED notifications can be retried; this one is ${log.status}.`,
      );
    }
    const jobId = `notify-${log.id}`;

    // Atomic FAILED -> QUEUED so a double click cannot enqueue twice.
    const claimed = await this.prisma.notification_logs.updateMany({
      where: { id: log.id, status: 'FAILED' },
      data: { status: 'QUEUED', error: null, updated_at: new Date() },
    });
    if (claimed.count === 0) {
      throw new ConflictException('Notification is already being retried.');
    }
    try {
      const existing = await this.notificationsQueue.getJob(jobId);
      if (existing) {
        await existing.remove();
      }
      const outcome = await this.enqueueLogDelivery(log, jobId);
      if (outcome === 'UNDELIVERABLE') {
        throw new ConflictException(
          'This notification can no longer be delivered (alert or channel removed).',
        );
      }
    } catch (error) {
      await this.prisma.notification_logs.updateMany({
        where: { id: log.id, status: 'QUEUED' },
        data: {
          status: 'FAILED',
          error:
            error instanceof ConflictException
              ? 'Alert no longer deliverable'
              : 'Retry could not be enqueued',
        },
      });
      throw error instanceof ConflictException
        ? error
        : new ServiceUnavailableException(
            'The notification queue is unavailable. Try again shortly.',
          );
    }
    return { id: log.id, channel: log.channel, status: 'QUEUED' };
  }

  /**
   * Alerts persisted before the worker crashed (or the queue failed) but never
   * handed to dispatch have no notification_logs at all. Re-run the idempotent
   * dispatch for recent PENDING monitoring alerts; per-user/channel unique logs
   * make a repeat harmless.    */
  private async dispatchUndeliveredAlerts(
    now: number,
    minAgeMinutes: number,
  ): Promise<void> {
    // Alerts intentionally skipped (no entitlement, all recipients opted out)
    // are marked SUPPRESSED by dispatchAlertNotifications and so never match
    // this filter: only genuine orphans remain, and they cannot starve behind
    // a growing pile of skipped rows. Newest first so a fresh orphan is
    // recovered before it ages out of the 24h window.
    const orphans = await this.prisma.alerts.findMany({
      where: {
        status: 'PENDING',
        category: 'MONITORING',
        created_at: {
          lt: new Date(now - minAgeMinutes * 60_000),
          gt: new Date(now - 24 * 3_600_000),
        },
        notification_logs: { none: {} },
      },
      orderBy: { created_at: 'desc' },
      take: 50,
      select: { id: true },
    });
    await Promise.all(
      orphans.map(async (alert) => {
        try {
          await this.dispatchAlertNotifications(alert.id);
        } catch (error) {
          this.logger.warn(
            `Undelivered alert=${alert.id} dispatch failed: ${error instanceof Error ? error.message : 'unknown'}`,
          );
        }
      }),
    );
  }

  private buildPreferenceUpdateFields(dto: UpdateNotificationPreferencesDto) {
    return {
      ...(dto.emailEnabled !== undefined
        ? { email_enabled: dto.emailEnabled }
        : {}),
      ...(dto.criticalAlerts !== undefined
        ? { critical_alerts: dto.criticalAlerts }
        : {}),
      ...(dto.warningAlerts !== undefined
        ? { warning_alerts: dto.warningAlerts }
        : {}),
      ...(dto.dailySummary !== undefined
        ? { daily_summary: dto.dailySummary }
        : {}),
      ...(dto.weeklySummary !== undefined
        ? { weekly_summary: dto.weeklySummary }
        : {}),
    };
  }

  private async markExpired(logId: string): Promise<void> {
    await this.prisma.notification_logs.updateMany({
      where: { id: logId, status: 'QUEUED' },
      data: {
        status: 'FAILED',
        error: 'Not delivered within the retry window',
      },
    });
  }

  private buildPlainEnglishAlertEmail(alert: {
    id: string;
    title: string;
    body: string;
    severity: string;
    recommended_action?: string | null;
    payload?: unknown;
    created_at?: Date;
  }): string {
    const occurredAt = (alert.created_at ?? new Date()).toISOString();
    const evidenceSummary =
      alert.payload && typeof alert.payload === 'object'
        ? JSON.stringify(alert.payload)
        : 'See dashboard alert details.';
    const nextStep =
      alert.recommended_action ??
      'Review this finding in your Email Health & Security dashboard.';

    return [
      `Security Alert (${alert.severity}): ${alert.title}`,
      '',
      `What happened: ${alert.body}`,
      `When it happened: ${occurredAt}`,
      'Why it matters: Unresolved DNS or email authentication issues can affect email deliverability or allow unauthorized senders to impersonate your domain.',
      `Observed evidence: ${evidenceSummary}`,
      `What to do next: ${nextStep}`,
      `Reference ID: ${alert.id}`,
    ].join('\n');
  }
}
