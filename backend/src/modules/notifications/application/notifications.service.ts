import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Queue } from 'bullmq';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  NOTIFICATION_JOBS,
  NOTIFICATIONS_QUEUE,
} from '../../../infrastructure/queue/queue.constants';
import { SendAlertEmailPayload } from '../../../infrastructure/queue/queue.types';
import {
  ListAlertsQueryDto,
  UpdateNotificationPreferencesDto,
} from '../presentation/dto/notifications.dto';

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue: Queue<SendAlertEmailPayload>,
  ) {}

  async listAlerts(organisationId: string, query: ListAlertsQueryDto) {
    const where = {
      organisation_id: organisationId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.severity ? { severity: query.severity } : {}),
    };

    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.alerts.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.alerts.count({ where }),
    ]);

    return {
      items: items.map((a) => ({
        id: a.id,
        organisationId: a.organisation_id,
        domainId: a.domain_id ?? null,
        monitoringDomainId: a.monitoring_domain_id,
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
      page: query.page,
      limit: query.limit,
    };
  }

  async getAlert(organisationId: string, alertId: string) {
    const alert = await this.prisma.alerts.findFirst({
      where: { id: alertId, organisation_id: organisationId },
    });
    if (!alert) {
      throw new NotFoundException('Alert not found.');
    }

    return {
      id: alert.id,
      organisationId: alert.organisation_id,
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
      relatedDmarcReportId: alert.related_dmarc_report_id ?? null,
      payload: alert.payload,
      status: alert.status,
      sentAt: alert.sent_at?.toISOString() ?? null,
      acknowledgedAt: alert.acknowledged_at?.toISOString() ?? null,
      resolvedAt: alert.resolved_at?.toISOString() ?? null,
      createdAt: alert.created_at.toISOString(),
    };
  }

  async acknowledgeAlert(
    organisationId: string,
    alertId: string,
    userId: string,
  ) {
    const now = new Date();
    const updated = await this.prisma.alerts.updateMany({
      where: { id: alertId, organisation_id: organisationId },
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

  async resolveAlert(organisationId: string, alertId: string, userId: string) {
    const now = new Date();
    const updated = await this.prisma.alerts.updateMany({
      where: { id: alertId, organisation_id: organisationId },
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

  async suppressAlert(organisationId: string, alertId: string) {
    const now = new Date();
    const updated = await this.prisma.alerts.updateMany({
      where: { id: alertId, organisation_id: organisationId },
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

  async getPreferences(organisationId: string, userId: string) {
    const pref = await this.prisma.notification_preferences.upsert({
      where: {
        organisation_id_user_id: {
          organisation_id: organisationId,
          user_id: userId,
        },
      },
      create: {
        organisation_id: organisationId,
        user_id: userId,
      },
      update: {},
    });

    return {
      organisationId: pref.organisation_id,
      emailEnabled: pref.email_enabled,
      criticalAlerts: pref.critical_alerts,
      warningAlerts: pref.warning_alerts,
      dailySummary: pref.daily_summary,
      weeklySummary: pref.weekly_summary,
    };
  }

  async updatePreferences(
    organisationId: string,
    userId: string,
    dto: UpdateNotificationPreferencesDto,
  ) {
    const pref = await this.prisma.notification_preferences.upsert({
      where: {
        organisation_id_user_id: {
          organisation_id: organisationId,
          user_id: userId,
        },
      },
      create: {
        organisation_id: organisationId,
        user_id: userId,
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
      },
      update: {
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
      },
    });

    return {
      organisationId: pref.organisation_id,
      emailEnabled: pref.email_enabled,
      criticalAlerts: pref.critical_alerts,
      warningAlerts: pref.warning_alerts,
      dailySummary: pref.daily_summary,
      weeklySummary: pref.weekly_summary,
    };
  }

  async listDeliveryLogs(
    organisationId: string,
    userId: string,
    { page, limit }: { page: number; limit: number } = { page: 1, limit: 20 },
  ) {
    const where = {
      user_id: userId,
      alerts: { organisation_id: organisationId },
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

  async dispatchAlertNotifications(alertId: string): Promise<number> {
    const alert = await this.prisma.alerts.findUnique({
      where: { id: alertId },
    });
    if (!alert || alert.status === 'SUPPRESSED') {
      return 0;
    }

    const members = await this.prisma.organisation_members.findMany({
      where: { organisation_id: alert.organisation_id },
      include: {
        users: { select: { id: true, email: true, deleted_at: true } },
        notification_preferences: true,
      },
    });

    const isCritical =
      alert.severity === 'CRITICAL' || alert.severity === 'HIGH';
    let enqueuedCount = 0;

    for (const member of members) {
      if (member.users.deleted_at !== null) {
        continue;
      }

      const prefs = member.notification_preferences;
      const emailEnabled = prefs ? prefs.email_enabled : true;
      const categoryEnabled = isCritical
        ? (prefs?.critical_alerts ?? true)
        : (prefs?.warning_alerts ?? true);

      if (!emailEnabled || !categoryEnabled) {
        continue;
      }

      const existing = await this.prisma.notification_logs.findFirst({
        where: { alert_id: alert.id, user_id: member.user_id },
      });
      if (existing) {
        continue;
      }

      // Persist notification log BEFORE enqueueing BullMQ delivery
      const log = await this.prisma.notification_logs.create({
        data: {
          user_id: member.user_id,
          alert_id: alert.id,
          email: member.users.email,
          template: `alert.${alert.type.toLowerCase()}`,
          subject: `[${alert.severity}] ${alert.title}`,
          status: 'QUEUED',
        },
      });

      const correlationId = randomUUID();
      try {
        await this.notificationsQueue.add(
          NOTIFICATION_JOBS.SEND_ALERT_EMAIL,
          {
            notificationLogId: log.id,
            alertId: alert.id,
            userId: member.user_id,
            email: member.users.email,
            subject: log.subject,
            textBody: this.buildPlainEnglishAlertEmail(alert),
            correlationId,
            idempotencyKey: `notify-${log.id}`,
            requestedAt: new Date().toISOString(),
          },
          { jobId: `notify-${log.id}` },
        );
        enqueuedCount += 1;
      } catch (error) {
        const msg =
          error instanceof Error ? error.message : 'Queue unavailable';
        this.logger.warn(
          `Failed to enqueue notification log=${log.id}: ${msg}`,
        );
      }
    }

    return enqueuedCount;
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
