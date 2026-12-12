import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';

export const EXPORT_RATE_LIMIT = { limit: 3, windowSeconds: 24 * 60 * 60 };

/** Caps keep the export bounded; `truncated` tells the user when one applied. */
export const EXPORT_LIMITS = {
  domains: 500,
  scans: 500,
  alerts: 1000,
  sessions: 200,
  auditEvents: 1000,
  decisions: 1000,
} as const;

export interface UserDataExport {
  exportedAt: string;
  format: 'domainpulse-user-export/v1';
  notes: string[];
  truncated: Record<string, boolean>;
  profile: Record<string, unknown>;
  workspaceMemberships: Record<string, unknown>[];
  domains: Record<string, unknown>[];
  scans: Record<string, unknown>[];
  alerts: Record<string, unknown>[];
  notificationPreferences: Record<string, unknown> | null;
  sessions: Record<string, unknown>[];
  auditEvents: Record<string, unknown>[];
  dmarcSenderDecisions: Record<string, unknown>[];
}

/**
 * Subject-access export for the authenticated user (UK GDPR art. 15/20).
 *
 * Scoping rules (documented decision): only rows the user themselves own or
 * created are exported (`user_id = userId`, their own membership rows, their
 * own audit events). Workspace data created by colleagues is not exported
 * even when the user can see it, so no other person's data can leak.
 * Secrets are never exported: no token hashes, no webhook URLs/ciphertext
 * (only booleans), no IP hashes, no raw scan evidence.
 */
@Injectable()
export class DataExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
  ) {}

  /** Rate-limited (3/day/user), audited export entry point. */
  async exportForUser(userId: string): Promise<UserDataExport> {
    const result = await this.rateLimit.consume(
      `ratelimit:user_export:${userId}`,
      EXPORT_RATE_LIMIT.limit,
      EXPORT_RATE_LIMIT.windowSeconds,
    );
    if (!result.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message:
            'You can download your data up to 3 times per day. Please try again later.',
          retryAfterSeconds: result.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const data = await this.buildExport(userId);
    await this.prisma.audit_logs.create({
      data: {
        actor_user_id: userId,
        action: 'user.data_exported',
        entity_type: 'user',
        entity_id: userId,
        after: {
          domains: data.domains.length,
          scans: data.scans.length,
          alerts: data.alerts.length,
        },
      },
    });
    return data;
  }

  async buildExport(userId: string): Promise<UserDataExport> {
    const L = EXPORT_LIMITS;
    const user = await this.prisma.users.findFirstOrThrow({
      where: { id: userId, deleted_at: null },
      select: {
        id: true,
        email: true,
        name: true,
        company_name: true,
        role: true,
        marketing_opt_in: true,
        email_verified_at: true,
        last_login_at: true,
        created_at: true,
        updated_at: true,
      },
    });

    // Fetch cap+1 rows to detect truncation without a count query.
    const [
      memberships,
      domains,
      monitors,
      scans,
      alerts,
      prefs,
      sessions,
      audit,
      decisions,
    ] = await Promise.all([
      this.prisma.workspace_memberships.findMany({
        where: { user_id: userId },
        select: {
          role: true,
          joined_at: true,
          workspace: {
            select: { id: true, name: true, workspace_type: true },
          },
        },
      }),
      this.prisma.domains.findMany({
        where: { user_id: userId },
        orderBy: { created_at: 'desc' },
        take: L.domains + 1,
        select: {
          id: true,
          name: true,
          workspace_id: true,
          created_at: true,
          verified_at: true,
          verification_status: true,
          verification_method: true,
          current_score: true,
          current_grade: true,
          last_scanned_at: true,
          deleted_at: true,
        },
      }),
      this.prisma.monitoring_domains.findMany({
        where: { user_id: userId },
        select: {
          domain_id: true,
          active: true,
          status: true,
          interval_hours: true,
          last_scanned_at: true,
          created_at: true,
        },
      }),
      this.prisma.scans.findMany({
        where: { user_id: userId },
        orderBy: { created_at: 'desc' },
        take: L.scans + 1,
        select: {
          id: true,
          normalized_domain: true,
          domain_id: true,
          source: true,
          status: true,
          score_total: true,
          score_delivery: true,
          score_security: true,
          grade: true,
          created_at: true,
          completed_at: true,
          scan_checks: {
            select: { check_type: true, status: true, score: true },
          },
        },
      }),
      this.prisma.alerts.findMany({
        where: { user_id: userId },
        orderBy: { created_at: 'desc' },
        take: L.alerts + 1,
        select: {
          id: true,
          domain_id: true,
          type: true,
          severity: true,
          title: true,
          status: true,
          lifecycle_status: true,
          created_at: true,
          acknowledged_at: true,
          resolved_at: true,
        },
      }),
      this.prisma.notification_preferences.findUnique({
        where: { user_id: userId },
        select: {
          email_enabled: true,
          critical_alerts: true,
          warning_alerts: true,
          daily_summary: true,
          weekly_summary: true,
          slack_enabled: true,
          teams_enabled: true,
          slack_webhook_url_encrypted: true,
          teams_webhook_url_encrypted: true,
        },
      }),
      this.prisma.sessions.findMany({
        where: { user_id: userId },
        orderBy: { created_at: 'desc' },
        take: L.sessions + 1,
        select: {
          id: true,
          user_agent: true,
          created_at: true,
          last_seen_at: true,
          expires_at: true,
          revoked_at: true,
        },
      }),
      this.prisma.audit_logs.findMany({
        where: {
          OR: [
            { actor_user_id: userId },
            { entity_type: 'user', entity_id: userId },
          ],
        },
        orderBy: { created_at: 'desc' },
        take: L.auditEvents + 1,
        select: {
          id: true,
          action: true,
          entity_type: true,
          entity_id: true,
          created_at: true,
        },
      }),
      this.prisma.dmarc_sender_decisions.findMany({
        where: { user_id: userId },
        orderBy: { decided_at: 'desc' },
        take: L.decisions + 1,
        select: {
          id: true,
          domain_id: true,
          sender_id: true,
          status: true,
          reason: true,
          decided_at: true,
        },
      }),
    ]);

    const cap = <T>(rows: T[], limit: number) => ({
      rows: rows.slice(0, limit),
      truncated: rows.length > limit,
    });
    const d = cap(domains, L.domains);
    const sc = cap(scans, L.scans);
    const al = cap(alerts, L.alerts);
    const se = cap(sessions, L.sessions);
    const au = cap(audit, L.auditEvents);
    const de = cap(decisions, L.decisions);
    const monitorByDomain = new Map(monitors.map((m) => [m.domain_id, m]));

    return {
      exportedAt: new Date().toISOString(),
      format: 'domainpulse-user-export/v1',
      notes: [
        'Contains data you own or created. Data created by other members of a shared workspace is not included.',
        'Secrets are excluded: sign-in tokens, session token hashes, webhook addresses and IP address hashes.',
        'Scans list summary results only; full DNS evidence is available from each report.',
        'Where "truncated" is true for a section, only the most recent rows are included.',
      ],
      truncated: {
        domains: d.truncated,
        scans: sc.truncated,
        alerts: al.truncated,
        sessions: se.truncated,
        auditEvents: au.truncated,
        dmarcSenderDecisions: de.truncated,
      },
      profile: {
        id: user.id,
        email: user.email,
        name: user.name,
        companyName: user.company_name,
        platformRole: user.role,
        marketingOptIn: user.marketing_opt_in,
        emailVerifiedAt: user.email_verified_at,
        lastLoginAt: user.last_login_at,
        createdAt: user.created_at,
        updatedAt: user.updated_at,
      },
      workspaceMemberships: memberships.map((m) => ({
        workspaceId: m.workspace.id,
        workspaceName: m.workspace.name,
        workspaceType: m.workspace.workspace_type,
        role: m.role,
        joinedAt: m.joined_at,
      })),
      domains: d.rows.map((row) => {
        const monitor = monitorByDomain.get(row.id);
        return {
          id: row.id,
          name: row.name,
          workspaceId: row.workspace_id,
          createdAt: row.created_at,
          deletedAt: row.deleted_at,
          verification: {
            status: row.verification_status,
            method: row.verification_method,
            verifiedAt: row.verified_at,
          },
          currentScore: row.current_score,
          currentGrade: row.current_grade,
          lastScannedAt: row.last_scanned_at,
          monitoring: monitor
            ? {
                active: monitor.active,
                status: monitor.status,
                intervalHours: monitor.interval_hours,
                lastScannedAt: monitor.last_scanned_at,
                createdAt: monitor.created_at,
              }
            : null,
        };
      }),
      scans: sc.rows.map((row) => ({
        id: row.id,
        domain: row.normalized_domain,
        domainId: row.domain_id,
        source: row.source,
        status: row.status,
        scoreTotal: row.score_total,
        scoreDelivery: row.score_delivery,
        scoreSecurity: row.score_security,
        grade: row.grade,
        createdAt: row.created_at,
        completedAt: row.completed_at,
        checks: row.scan_checks.map((c) => ({
          type: c.check_type,
          status: c.status,
          score: c.score,
        })),
      })),
      alerts: al.rows.map((row) => ({
        id: row.id,
        domainId: row.domain_id,
        type: row.type,
        severity: row.severity,
        title: row.title,
        status: row.status,
        lifecycleStatus: row.lifecycle_status,
        createdAt: row.created_at,
        acknowledgedAt: row.acknowledged_at,
        resolvedAt: row.resolved_at,
      })),
      notificationPreferences: prefs
        ? {
            emailEnabled: prefs.email_enabled,
            criticalAlerts: prefs.critical_alerts,
            warningAlerts: prefs.warning_alerts,
            dailySummary: prefs.daily_summary,
            weeklySummary: prefs.weekly_summary,
            slackEnabled: prefs.slack_enabled,
            teamsEnabled: prefs.teams_enabled,
            slackWebhookConfigured: Boolean(prefs.slack_webhook_url_encrypted),
            teamsWebhookConfigured: Boolean(prefs.teams_webhook_url_encrypted),
          }
        : null,
      sessions: se.rows.map((row) => ({
        id: row.id,
        userAgent: row.user_agent,
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        expiresAt: row.expires_at,
        revokedAt: row.revoked_at,
      })),
      auditEvents: au.rows.map((row) => ({
        id: row.id,
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id,
        createdAt: row.created_at,
      })),
      dmarcSenderDecisions: de.rows.map((row) => ({
        id: row.id,
        domainId: row.domain_id,
        senderId: row.sender_id,
        status: row.status,
        reason: row.reason,
        decidedAt: row.decided_at,
      })),
    };
  }
}
