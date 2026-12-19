import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { eraseUserAccount } from '../../users/application/account-erasure';
import { adminAuditData, AdminAuditContext } from './admin-audit';
import { redactAuditPayload } from './redact-audit-payload';
import { AdminWindow, BoolString } from '../presentation/dto/admin-ops.dto';
import { withAuditContext } from '../../../common/audit/with-audit-context';

const WINDOW_MS: Record<Exclude<AdminWindow, 'all'>, number> = {
  '24h': 24 * 3600 * 1000,
  '7d': 7 * 24 * 3600 * 1000,
  '30d': 30 * 24 * 3600 * 1000,
};

/** Below this many rows an exact count is cheap; above it we use the estimate. */
const EXACT_COUNT_THRESHOLD = 50_000;
const DEFAULT_ACTIVE_DAYS = 30;
const DISTINCT_CACHE_TTL_MS = 5 * 60 * 1000;
const DISTINCT_LOOKBACK_DAYS = 90;

/** Actions written by the admin module itself; always offered as filters. */
const KNOWN_ADMIN_ACTIONS = [
  'admin.user_viewed',
  'admin.user_role_updated',
  'admin.user_suspended',
  'admin.user_reactivated',
  'admin.user_sessions_revoked',
  'admin.user_deleted',
  'admin.scan_viewed',
  'admin.scan_retried',
  'admin.domain_viewed',
  'admin.domain_removed',
  'admin.domain_monitoring_suspended',
  'admin.domain_verification_revoked',
  'admin.dmarc_import_retried',
  'admin.dmarc_reprocess_requested',
  'admin.queue_job_retried',
  'admin.notification_retried',
];
const KNOWN_ENTITY_TYPES = [
  'user',
  'scan',
  'domain',
  'monitoring_domain',
  'alert',
  'notification_log',
  'queue_job',
  'dmarc_import',
];

export function windowSince(window: AdminWindow): Date | undefined {
  return window === 'all'
    ? undefined
    : new Date(Date.now() - WINDOW_MS[window]);
}

@Injectable()
export class AdminService {
  private distinctCache?: {
    expiresAt: number;
    actions: string[];
    entityTypes: string[];
  };

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Cheap row estimate for huge tables: planner statistics (pg_class.reltuples)
   * when the table is large, an exact COUNT only when it is small (so the
   * number stays exact until it would become expensive).
   */
  private async countOrEstimate(
    table: 'scans',
  ): Promise<{ value: number; estimated: boolean }> {
    try {
      const rows = await this.prisma.$queryRaw<
        Array<{ estimate: bigint | number }>
      >`
        SELECT reltuples::bigint AS estimate FROM pg_class
        WHERE oid = to_regclass(${`public.${table}`})`;
      const estimate = Number(rows?.[0]?.estimate ?? -1);
      if (Number.isFinite(estimate) && estimate >= EXACT_COUNT_THRESHOLD) {
        return { value: estimate, estimated: true };
      }
    } catch {
      // fall through to the exact count
    }
    return { value: await this.prisma.scans.count(), estimated: false };
  }

  /**
   * Platform KPIs. Definitions (documented decisions):
   * - activeUsers: not deleted and `last_login_at` within `activeDays`
   *   (default 30); inactiveUsers = totalUsers - activeUsers (never signed in
   *   counts as inactive).
   * - scan success rate: (COMPLETE + PARTIAL) / (COMPLETE + PARTIAL + FAILED)
   *   among scans created in the window; null when none finished.
   *   PARTIAL counts as success because a result was produced.
   * - totalScans: exact below 50k rows, planner estimate above
   *   (`totalScansEstimated`) so this endpoint never scans the whole table.
   */
  async getOverview(
    window: AdminWindow = '7d',
    activeDays = DEFAULT_ACTIVE_DAYS,
  ) {
    const since = windowSince(window);
    const createdAtFilter = since ? { created_at: { gte: since } } : {};
    const receivedAtFilter = since ? { received_at: { gte: since } } : {};
    const activeSince = new Date(Date.now() - activeDays * 24 * 3600 * 1000);
    const durationSince = since
      ? Prisma.sql`AND created_at >= ${since}`
      : Prisma.empty;

    const [
      totalUsers,
      activeUsers,
      newUsers,
      totalDomains,
      verifiedDomains,
      totalScansInfo,
      scansByStatus,
      avgDurationRows,
      lastScheduledScan,
      alertsBySeverity,
      alertsByStatus,
      pendingAlerts,
      notificationsByStatus,
      dmarcImportsByStatus,
      totalStoredReports,
      monitorsByStatus,
      activeMonitors,
      failingMonitors,
    ] = await Promise.all([
      this.prisma.users.count({ where: { deleted_at: null } }),
      this.prisma.users.count({
        where: { deleted_at: null, last_login_at: { gte: activeSince } },
      }),
      this.prisma.users.count({
        where: { deleted_at: null, ...createdAtFilter },
      }),
      this.prisma.domains.count({ where: { deleted_at: null } }),
      this.prisma.domains.count({
        where: { deleted_at: null, verified_at: { not: null } },
      }),
      this.countOrEstimate('scans'),
      this.prisma.scans.groupBy({
        by: ['status'],
        where: createdAtFilter,
        _count: { _all: true },
      }),
      this.prisma.$queryRaw<Array<{ avg_seconds: number | null }>>`
        SELECT AVG(EXTRACT(EPOCH FROM (completed_at - started_at)))::float AS avg_seconds
        FROM scans
        WHERE status IN ('COMPLETE', 'PARTIAL')
          AND started_at IS NOT NULL AND completed_at IS NOT NULL
          ${durationSince}`,
      this.prisma.scans.findFirst({
        where: { source: 'MONITOR', status: { in: ['COMPLETE', 'PARTIAL'] } },
        orderBy: { completed_at: 'desc' },
        select: { completed_at: true },
      }),
      this.prisma.alerts.groupBy({
        by: ['severity'],
        where: createdAtFilter,
        _count: { _all: true },
      }),
      this.prisma.alerts.groupBy({
        by: ['status'],
        where: createdAtFilter,
        _count: { _all: true },
      }),
      this.prisma.alerts.count({ where: { status: 'PENDING' } }),
      this.prisma.notification_logs.groupBy({
        by: ['status'],
        where: createdAtFilter,
        _count: { _all: true },
      }),
      this.prisma.dmarc_report_imports.groupBy({
        by: ['status'],
        where: receivedAtFilter,
        _count: { _all: true },
      }),
      this.prisma.dmarc_reports.count(),
      this.prisma.monitoring_domains.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.monitoring_domains.count({ where: { active: true } }),
      this.prisma.monitoring_domains.count({
        where: { consecutive_failures: { gt: 0 } },
      }),
    ]);

    const toMap = <K extends string>(
      rows: Array<{ _count: { _all: number } } & Record<string, unknown>>,
      key: K,
    ): Record<string, number> =>
      Object.fromEntries(rows.map((r) => [String(r[key]), r._count._all]));
    const scanStatus = toMap(scansByStatus, 'status');
    const complete = scanStatus.COMPLETE ?? 0;
    const partial = scanStatus.PARTIAL ?? 0;
    const failed = scanStatus.FAILED ?? 0;
    const finished = complete + partial + failed;
    const windowScans = Object.values(scanStatus).reduce((a, b) => a + b, 0);
    const avgSeconds = avgDurationRows?.[0]?.avg_seconds ?? null;
    const importStatus = toMap(dmarcImportsByStatus, 'status');

    return {
      // Backwards-compatible flat fields
      totalUsers,
      totalDomains,
      verifiedDomains,
      totalScans: totalScansInfo.value,
      activeMonitors,
      pendingAlerts,
      window,
      windowScans,
      windowFailedScans: failed,
      windowNewUsers: newUsers,
      lastMonitoringRunAt:
        lastScheduledScan?.completed_at?.toISOString() ?? null,
      // KPI groups
      totalScansEstimated: totalScansInfo.estimated,
      users: {
        total: totalUsers,
        active: activeUsers,
        inactive: Math.max(0, totalUsers - activeUsers),
        activeDays,
        newInWindow: newUsers,
      },
      scans: {
        inWindow: windowScans,
        byStatus: scanStatus,
        failed,
        successRate: finished > 0 ? (complete + partial) / finished : null,
        avgDurationSeconds:
          avgSeconds === null ? null : Math.round(avgSeconds * 10) / 10,
      },
      alerts: {
        bySeverity: toMap(alertsBySeverity, 'severity'),
        byDeliveryStatus: toMap(alertsByStatus, 'status'),
        notificationsByStatus: toMap(notificationsByStatus, 'status'),
        pending: pendingAlerts,
      },
      dmarc: {
        importsByStatus: importStatus,
        failedImports: importStatus.FAILED ?? 0,
        duplicateImports: importStatus.DUPLICATE ?? 0,
        totalStoredReports,
      },
      monitoring: {
        active: activeMonitors,
        failing: failingMonitors,
        paused: toMap(monitorsByStatus, 'status').PAUSED ?? 0,
        byStatus: toMap(monitorsByStatus, 'status'),
      },
    };
  }

  async listUsers(
    page = 1,
    limit = 20,
    search?: string,
    role?: 'USER' | 'ADMIN',
    options: {
      emailVerified?: BoolString;
      accountStatus?: 'ACTIVE' | 'SUSPENDED';
      sort?: 'created_at' | 'last_login_at' | 'email' | 'role';
      order?: 'asc' | 'desc';
    } = {},
  ) {
    const skip = (page - 1) * limit;
    const where: Prisma.usersWhereInput = {
      deleted_at: null,
      ...(role ? { role } : {}),
      ...(options.accountStatus ? { status: options.accountStatus } : {}),
      ...(options.emailVerified === 'true'
        ? { email_verified_at: { not: null } }
        : options.emailVerified === 'false'
          ? { email_verified_at: null }
          : {}),
      ...(search?.trim()
        ? {
            OR: [
              {
                email: {
                  contains: search.trim(),
                  mode: 'insensitive',
                },
              },
              {
                name: { contains: search.trim(), mode: 'insensitive' },
              },
            ],
          }
        : {}),
    };
    const sortField = options.sort ?? 'created_at';
    const order = options.order ?? 'desc';
    // Nulls last so "last login" sorts never lead with never-signed-in users.
    const orderBy: Prisma.usersOrderByWithRelationInput[] =
      sortField === 'last_login_at'
        ? [{ last_login_at: { sort: order, nulls: 'last' } }, { id: 'asc' }]
        : [{ [sortField]: order }, { id: 'asc' }];

    const [rows, total] = await Promise.all([
      this.prisma.users.findMany({
        where,
        orderBy,
        skip,
        take: limit,
        select: {
          id: true,
          email: true,
          name: true,
          company_name: true,
          role: true,
          status: true,
          suspended_reason: true,
          email_verified_at: true,
          last_login_at: true,
          created_at: true,
          _count: {
            select: { domains: { where: { deleted_at: null } } },
          },
        },
      }),
      this.prisma.users.count({ where }),
    ]);

    return {
      items: rows.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        companyName: u.company_name,
        role: u.role,
        status: u.status,
        suspendedReason: u.suspended_reason,
        emailVerifiedAt: u.email_verified_at?.toISOString() ?? null,
        lastLoginAt: u.last_login_at?.toISOString() ?? null,
        createdAt: u.created_at.toISOString(),
        domainCount: u._count.domains,
      })),
      total,
      page,
      limit,
    };
  }

  async updateUserRole(
    targetUserId: string,
    role: 'USER' | 'ADMIN',
    actorUserId: string,
    reason?: string,
    ctx?: AdminAuditContext,
  ) {
    if (targetUserId === actorUserId && role !== 'ADMIN') {
      throw new BadRequestException(
        'You cannot demote your own admin account.',
      );
    }

    const existing = await this.prisma.users.findFirst({
      where: { id: targetUserId, deleted_at: null },
      select: { id: true, role: true, email_verified_at: true },
    });
    if (!existing) {
      throw new NotFoundException('User not found.');
    }

    // Business rule: platform ADMIN grants full control, so only accounts
    // that have proven ownership of their email may be promoted.
    if (
      role === 'ADMIN' &&
      existing.role !== 'ADMIN' &&
      !existing.email_verified_at
    ) {
      throw new BadRequestException(
        'Only users with a verified email can be made platform admin.',
      );
    }

    const trimmedReason = reason?.trim();
    const updated = await this.prisma.$transaction(async (tx) => {
      // Serialise every admin-role change. Without the lock, two admins
      // demoting each other concurrently both read "2 admins" and both
      // commit, leaving the platform with none.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin-role-change'))`;

      const current = await tx.users.findFirst({
        where: { id: targetUserId, deleted_at: null },
        select: { role: true },
      });
      if (!current) {
        throw new NotFoundException('User not found.');
      }

      if (current.role === 'ADMIN' && role !== 'ADMIN') {
        const adminCount = await tx.users.count({
          where: { deleted_at: null, role: 'ADMIN', status: 'ACTIVE' },
        });
        if (adminCount <= 1) {
          throw new BadRequestException(
            'Cannot remove the last platform admin.',
          );
        }
      }

      const row = await tx.users.update({
        where: { id: targetUserId },
        data: { role },
        select: { id: true, email: true, role: true },
      });

      await tx.audit_logs.create({
        data: withAuditContext(
          adminAuditData(
            {
              actorUserId,
              action: 'admin.user_role_updated',
              entityType: 'user',
              entityId: targetUserId,
              before: { role: current.role },
              after: trimmedReason ? { role, reason: trimmedReason } : { role },
            },
            ctx,
          ),
        ),
      });

      return row;
    });

    return updated;
  }

  async getUserDetail(
    userId: string,
    actorUserId?: string,
    ctx?: AdminAuditContext,
  ) {
    const now = new Date();
    const user = await this.prisma.users.findFirst({
      where: { id: userId, deleted_at: null },
      select: {
        id: true,
        email: true,
        name: true,
        company_name: true,
        role: true,
        status: true,
        suspended_at: true,
        suspended_reason: true,
        email_verified_at: true,
        last_login_at: true,
        created_at: true,
        domains: {
          where: { deleted_at: null },
          orderBy: { created_at: 'desc' },
          select: {
            id: true,
            name: true,
            verified_at: true,
            current_score: true,
            current_grade: true,
          },
        },
        sessions: {
          where: { revoked_at: null, expires_at: { gt: now } },
          orderBy: { created_at: 'desc' },
          take: 10,
          select: {
            id: true,
            user_agent: true,
            created_at: true,
            last_seen_at: true,
            expires_at: true,
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    if (actorUserId) {
      await this.prisma.audit_logs.create({
        data: withAuditContext(
          adminAuditData(
            {
              actorUserId,
              action: 'admin.user_viewed',
              entityType: 'user',
              entityId: userId,
            },
            ctx,
          ),
        ),
      });
    }

    const activity = await this.getUserActivity(userId, 1, 10);

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      companyName: user.company_name,
      role: user.role,
      status: user.status,
      suspendedAt: user.suspended_at?.toISOString() ?? null,
      suspendedReason: user.suspended_reason,
      emailVerifiedAt: user.email_verified_at?.toISOString() ?? null,
      lastLoginAt: user.last_login_at?.toISOString() ?? null,
      createdAt: user.created_at.toISOString(),
      domains: user.domains.map((d) => ({
        id: d.id,
        name: d.name,
        verifiedAt: d.verified_at?.toISOString() ?? null,
        currentScore: d.current_score,
        currentGrade: d.current_grade,
      })),
      activeSessions: user.sessions.map((s) => ({
        id: s.id,
        userAgent: s.user_agent,
        createdAt: s.created_at.toISOString(),
        lastSeenAt: s.last_seen_at?.toISOString() ?? null,
        expiresAt: s.expires_at.toISOString(),
      })),
      recentActivity: activity.items,
      recentActivityTotal: activity.total,
    };
  }

  /**
   * Paginated activity timeline for one user: audit rows where the user is the
   * actor or the entity, merged with their scans, newest first. Each source is
   * fetched up to `page * limit` rows and merged in memory (page is capped at
   * 50 by the DTO), which keeps ordering exact without a SQL UNION.
   */
  async getUserActivity(userId: string, page = 1, limit = 20) {
    const exists = await this.prisma.users.findFirst({
      where: { id: userId },
      select: { id: true },
    });
    if (!exists) {
      throw new NotFoundException('User not found.');
    }
    const skip = (page - 1) * limit;
    const take = skip + limit;
    const auditWhere: Prisma.audit_logsWhereInput = {
      OR: [
        { actor_user_id: userId },
        { entity_type: 'user', entity_id: userId },
      ],
    };
    const scanWhere: Prisma.scansWhereInput = { user_id: userId };

    const [audits, auditTotal, scans, scanTotal] = await Promise.all([
      this.prisma.audit_logs.findMany({
        where: auditWhere,
        orderBy: { created_at: 'desc' },
        take,
        select: {
          id: true,
          action: true,
          entity_type: true,
          entity_id: true,
          after: true,
          created_at: true,
        },
      }),
      this.prisma.audit_logs.count({ where: auditWhere }),
      this.prisma.scans.findMany({
        where: scanWhere,
        orderBy: { created_at: 'desc' },
        take,
        select: {
          id: true,
          normalized_domain: true,
          status: true,
          grade: true,
          source: true,
          created_at: true,
        },
      }),
      this.prisma.scans.count({ where: scanWhere }),
    ]);

    const merged = [
      ...audits.map((a) => ({
        type: 'AUDIT' as const,
        id: a.id,
        title: a.action,
        entityType: a.entity_type,
        entityId: a.entity_id,
        details: redactAuditPayload(a.after),
        createdAt: a.created_at,
      })),
      ...scans.map((sc) => ({
        type: 'SCAN' as const,
        id: sc.id,
        title: `scan.${sc.status.toLowerCase()}`,
        entityType: 'scan',
        entityId: sc.id,
        details: {
          domain: sc.normalized_domain,
          status: sc.status,
          grade: sc.grade,
          source: sc.source,
        },
        createdAt: sc.created_at,
      })),
    ]
      .sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime())
      .slice(skip, skip + limit);

    return {
      items: merged.map((m) => ({
        ...m,
        createdAt: m.createdAt.toISOString(),
      })),
      total: auditTotal + scanTotal,
      page,
      limit,
    };
  }

  async revokeUserSessions(
    userId: string,
    actorUserId: string,
    reason?: string,
    ctx?: AdminAuditContext,
  ) {
    // Revoking your own sessions would just sign the admin out mid-action;
    // the self-service sign-out routes exist for that.
    if (userId === actorUserId) {
      throw new BadRequestException(
        'You cannot revoke your own sessions from the admin console. Use sign out instead.',
      );
    }
    const existing = await this.prisma.users.findFirst({
      where: { id: userId, deleted_at: null },
      select: { id: true, role: true },
    });
    if (!existing) {
      throw new NotFoundException('User not found.');
    }

    const now = new Date();
    const trimmedReason = reason?.trim();
    const revokedCount = await this.prisma.$transaction(async (tx) => {
      const res = await tx.sessions.updateMany({
        where: { user_id: userId, revoked_at: null },
        data: { revoked_at: now },
      });

      await tx.audit_logs.create({
        data: withAuditContext(
          adminAuditData(
            {
              actorUserId,
              action: 'admin.user_sessions_revoked',
              entityType: 'user',
              entityId: userId,
              after: {
                revokedCount: res.count,
                targetRole: existing.role,
                ...(trimmedReason ? { reason: trimmedReason } : {}),
              },
            },
            ctx,
          ),
        ),
      });

      return res.count;
    });

    return { userId, revokedCount };
  }

  /**
   * Suspends an account: blocks every sign-in path, revokes all sessions and
   * pauses the user's monitors, atomically. Runs under the same advisory lock
   * as role changes so two admins cannot suspend/demote each other into a
   * platform with no active admin. Self-suspension is refused.
   */
  async suspendUser(
    targetUserId: string,
    actorUserId: string,
    reason: string,
    ctx?: AdminAuditContext,
  ) {
    if (targetUserId === actorUserId) {
      throw new BadRequestException('You cannot suspend your own account.');
    }
    const now = new Date();
    const trimmed = reason.trim();
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin-role-change'))`;
      const target = await tx.users.findFirst({
        where: { id: targetUserId, deleted_at: null },
        select: { id: true, role: true, status: true },
      });
      if (!target) {
        throw new NotFoundException('User not found.');
      }
      if (target.status === 'SUSPENDED') {
        throw new ConflictException('User is already suspended.');
      }
      if (target.role === 'ADMIN') {
        const activeAdmins = await tx.users.count({
          where: { deleted_at: null, role: 'ADMIN', status: 'ACTIVE' },
        });
        if (activeAdmins <= 1) {
          throw new BadRequestException(
            'Cannot suspend the last active platform admin.',
          );
        }
      }
      await tx.users.update({
        where: { id: targetUserId },
        data: {
          status: 'SUSPENDED',
          suspended_at: now,
          suspended_reason: trimmed,
          updated_at: now,
        },
      });
      const sessions = await tx.sessions.updateMany({
        where: { user_id: targetUserId, revoked_at: null },
        data: { revoked_at: now },
      });
      const monitors = await tx.monitoring_domains.updateMany({
        where: { user_id: targetUserId, active: true },
        data: {
          active: false,
          status: 'PAUSED',
          suspended_at: now,
          suspended_reason: 'USER_SUSPENDED',
        },
      });
      await tx.audit_logs.create({
        data: withAuditContext(
          adminAuditData(
            {
              actorUserId,
              action: 'admin.user_suspended',
              entityType: 'user',
              entityId: targetUserId,
              before: { status: 'ACTIVE', role: target.role },
              after: {
                status: 'SUSPENDED',
                reason: trimmed,
                sessionsRevoked: sessions.count,
                monitorsPaused: monitors.count,
              },
            },
            ctx,
          ),
        ),
      });
      return {
        userId: targetUserId,
        status: 'SUSPENDED' as const,
        sessionsRevoked: sessions.count,
        monitorsPaused: monitors.count,
      };
    });
  }

  /**
   * Lifts a suspension. Monitors are deliberately NOT auto-resumed: the owner
   * re-enables them, so a reactivated account cannot start scanning or
   * alerting unexpectedly.
   */
  async reactivateUser(
    targetUserId: string,
    actorUserId: string,
    reason?: string,
    ctx?: AdminAuditContext,
  ) {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const res = await tx.users.updateMany({
        where: { id: targetUserId, deleted_at: null, status: 'SUSPENDED' },
        data: {
          status: 'ACTIVE',
          suspended_at: null,
          suspended_reason: null,
          updated_at: now,
        },
      });
      if (res.count === 0) {
        const exists = await tx.users.findFirst({
          where: { id: targetUserId, deleted_at: null },
          select: { id: true },
        });
        if (!exists) throw new NotFoundException('User not found.');
        throw new ConflictException('User is not suspended.');
      }
      await tx.audit_logs.create({
        data: withAuditContext(
          adminAuditData(
            {
              actorUserId,
              action: 'admin.user_reactivated',
              entityType: 'user',
              entityId: targetUserId,
              before: { status: 'SUSPENDED' },
              after: reason?.trim()
                ? { status: 'ACTIVE', reason: reason.trim() }
                : { status: 'ACTIVE' },
            },
            ctx,
          ),
        ),
      });
      return { userId: targetUserId, status: 'ACTIVE' as const };
    });
  }

  /**
   * Admin-initiated account deletion. Reuses the single erasure routine (so
   * the last-admin and sole-owner protections apply) and requires a written
   * reason plus the target email typed back as confirmation. Deleting yourself
   * is refused here: the self-service flow exists for that. The audit row never
   * stores the (now erased) email.
   */
  async deleteUser(
    targetUserId: string,
    actorUserId: string,
    input: { reason: string; confirmEmail: string },
    ctx?: AdminAuditContext,
  ) {
    if (targetUserId === actorUserId) {
      throw new BadRequestException(
        'You cannot delete your own account from the admin console. Use account settings instead.',
      );
    }
    const target = await this.prisma.users.findFirst({
      where: { id: targetUserId, deleted_at: null },
      select: { id: true, email: true, role: true },
    });
    if (!target) {
      throw new NotFoundException('User not found.');
    }
    if (
      target.email.toLowerCase() !== input.confirmEmail.trim().toLowerCase()
    ) {
      throw new BadRequestException(
        'Confirmation email does not match the user being deleted.',
      );
    }

    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const erased = await eraseUserAccount(tx, targetUserId, now, actorUserId);
      if (!erased.erased) {
        throw new NotFoundException('User not found.');
      }
      await tx.audit_logs.create({
        data: withAuditContext(
          adminAuditData(
            {
              actorUserId,
              action: 'admin.user_deleted',
              entityType: 'user',
              entityId: targetUserId,
              before: { role: target.role },
              after: {
                reason: input.reason.trim(),
                deletedAt: now.toISOString(),
              },
            },
            ctx,
          ),
        ),
      });
      return erased;
    });

    return {
      userId: targetUserId,
      deleted: true as const,
      deletedAt: result.deletedAt.toISOString(),
    };
  }

  /** Nulls last so unscored/incomplete scans never lead a sort; id keeps paging stable. */
  private scanOrderBy(
    sort:
      | 'created_at'
      | 'completed_at'
      | 'score_total'
      | 'normalized_domain'
      | 'status' = 'created_at',
    order: 'asc' | 'desc' = 'desc',
  ): Prisma.scansOrderByWithRelationInput[] {
    if (sort === 'completed_at' || sort === 'score_total') {
      return [{ [sort]: { sort: order, nulls: 'last' } }, { id: 'asc' }];
    }
    return [{ [sort]: order }, { id: 'asc' }];
  }

  async listScans(
    page = 1,
    limit = 20,
    search?: string,
    status?: 'QUEUED' | 'RUNNING' | 'COMPLETE' | 'PARTIAL' | 'FAILED',
    scope?: 'anonymous' | 'user',
    options: {
      sort?:
        | 'created_at'
        | 'completed_at'
        | 'score_total'
        | 'normalized_domain'
        | 'status';
      order?: 'asc' | 'desc';
    } = {},
  ) {
    const skip = (page - 1) * limit;
    let scopeFilter: Prisma.scansWhereInput = {};
    if (scope === 'anonymous') {
      scopeFilter = { user_id: null };
    } else if (scope === 'user') {
      scopeFilter = { user_id: { not: null } };
    }

    const where: Prisma.scansWhereInput = {
      ...(search?.trim()
        ? {
            normalized_domain: {
              contains: search.trim(),
              mode: 'insensitive',
            },
          }
        : {}),
      ...(status ? { status } : {}),
      ...scopeFilter,
    };

    const [rows, total] = await Promise.all([
      this.prisma.scans.findMany({
        where,
        orderBy: this.scanOrderBy(options.sort, options.order),
        skip,
        take: limit,
        select: {
          id: true,
          normalized_domain: true,
          status: true,
          score_total: true,
          grade: true,
          rules_version: true,
          user_id: true,
          failure_reason: true,
          completed_at: true,
          created_at: true,
          users: {
            select: { email: true },
          },
        },
      }),
      this.prisma.scans.count({ where }),
    ]);

    return {
      items: rows.map((s) => ({
        scanId: s.id,
        domain: s.normalized_domain,
        status: s.status,
        scoreTotal: s.score_total,
        grade: s.grade,
        rulesVersion: s.rules_version,
        isAnonymous: s.user_id === null,
        ownerEmail: s.users?.email ?? null,
        failureReason: s.failure_reason,
        completedAt: s.completed_at?.toISOString() ?? null,
        createdAt: s.created_at.toISOString(),
      })),
      total,
      page,
      limit,
    };
  }

  async getScanDetail(scanId: string, actorUserId?: string) {
    const scan = await this.prisma.scans.findUnique({
      where: { id: scanId },
      select: {
        id: true,
        normalized_domain: true,
        status: true,
        score_total: true,
        score_delivery: true,
        score_security: true,
        grade: true,
        rules_version: true,
        failure_reason: true,
        user_id: true,
        started_at: true,
        completed_at: true,
        created_at: true,
        users: { select: { email: true } },
        scan_checks: {
          orderBy: { check_type: 'asc' },
          select: {
            check_type: true,
            category: true,
            status: true,
            score: true,
            max_score: true,
            summary: true,
            details: true,
          },
        },
      },
    });

    if (!scan) {
      throw new NotFoundException('Scan not found.');
    }

    if (actorUserId) {
      await this.prisma.audit_logs.create({
        data: withAuditContext({
          actor_user_id: actorUserId,
          action: 'admin.scan_viewed',
          entity_type: 'scan',
          entity_id: scan.id,
        }),
      });
    }

    return {
      scanId: scan.id,
      domain: scan.normalized_domain,
      status: scan.status,
      scoreTotal: scan.score_total,
      scoreDelivery: scan.score_delivery,
      scoreSecurity: scan.score_security,
      grade: scan.grade,
      rulesVersion: scan.rules_version,
      failureReason: scan.failure_reason,
      userId: scan.user_id,
      ownerEmail: scan.users?.email ?? null,
      startedAt: scan.started_at?.toISOString() ?? null,
      completedAt: scan.completed_at?.toISOString() ?? null,
      createdAt: scan.created_at.toISOString(),
      checks: scan.scan_checks.map((c) => ({
        checkType: c.check_type,
        category: c.category,
        status: c.status,
        score: c.score,
        maxScore: c.max_score,
        summary: c.summary,
        details: c.details,
      })),
    };
  }

  /**
   * Filter dropdown values. A whole-table DISTINCT on a large, append-only
   * table is expensive, so this reads only the recent window (indexed on
   * created_at), merges the actions the admin module itself writes, and
   * caches the result for a few minutes.
   */
  private async getAuditFilterOptions(): Promise<{
    actions: string[];
    entityTypes: string[];
  }> {
    const now = Date.now();
    if (this.distinctCache && this.distinctCache.expiresAt > now) {
      return this.distinctCache;
    }
    const lookback = {
      created_at: {
        gte: new Date(now - DISTINCT_LOOKBACK_DAYS * 24 * 3600 * 1000),
      },
    };
    const [actions, entityTypes] = await Promise.all([
      this.prisma.audit_logs.findMany({
        where: lookback,
        distinct: ['action'],
        select: { action: true },
      }),
      this.prisma.audit_logs.findMany({
        where: lookback,
        distinct: ['entity_type'],
        select: { entity_type: true },
      }),
    ]);
    const value = {
      expiresAt: now + DISTINCT_CACHE_TTL_MS,
      actions: [
        ...new Set([...KNOWN_ADMIN_ACTIONS, ...actions.map((a) => a.action)]),
      ].sort(),
      entityTypes: [
        ...new Set([
          ...KNOWN_ENTITY_TYPES,
          ...entityTypes.map((e) => e.entity_type),
        ]),
      ].sort(),
    };
    this.distinctCache = value;
    return value;
  }

  async listAuditLogs(
    page = 1,
    limit = 25,
    search?: string,
    action?: string,
    entityType?: string,
  ) {
    const skip = (page - 1) * limit;
    const trimmedSearch = search?.trim();
    const where: Prisma.audit_logsWhereInput = {
      ...(action?.trim() ? { action: action.trim() } : {}),
      ...(entityType?.trim() ? { entity_type: entityType.trim() } : {}),
      ...(trimmedSearch
        ? {
            users: {
              email: {
                contains: trimmedSearch,
                mode: 'insensitive',
              },
            },
          }
        : {}),
    };

    const [rows, total, filterOptions] = await Promise.all([
      this.prisma.audit_logs.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip,
        take: limit,
        select: {
          id: true,
          action: true,
          entity_type: true,
          entity_id: true,
          before: true,
          after: true,
          created_at: true,
          users: {
            select: { email: true },
          },
        },
      }),
      this.prisma.audit_logs.count({ where }),
      this.getAuditFilterOptions(),
    ]);

    return {
      items: rows.map((a) => ({
        id: a.id,
        action: a.action,
        entityType: a.entity_type,
        entityId: a.entity_id,
        // Secrets and personal emails that slipped into a payload are never
        // echoed to the admin UI; the stored row is untouched.
        before: redactAuditPayload(a.before),
        after: redactAuditPayload(a.after),
        actorEmail: a.users?.email ?? null,
        createdAt: a.created_at.toISOString(),
      })),
      availableActions: filterOptions.actions,
      availableEntityTypes: filterOptions.entityTypes,
      total,
      page,
      limit,
    };
  }

  async getMonitoringOperations(
    page = 1,
    limit = 20,
    search?: string,
    onlyFailing = false,
  ) {
    const skip = (page - 1) * limit;
    const where: Prisma.monitoring_domainsWhereInput = {
      ...(search?.trim()
        ? {
            name: {
              contains: search.trim(),
              mode: 'insensitive',
            },
          }
        : {}),
      ...(onlyFailing ? { consecutive_failures: { gt: 0 } } : {}),
    };

    const [
      totalMonitors,
      activeMonitors,
      failingMonitors,
      pendingAlerts,
      failedAlerts,
      rows,
      total,
      recentAlerts,
    ] = await Promise.all([
      this.prisma.monitoring_domains.count(),
      this.prisma.monitoring_domains.count({ where: { active: true } }),
      this.prisma.monitoring_domains.count({
        where: { consecutive_failures: { gt: 0 } },
      }),
      this.prisma.alerts.count({ where: { status: 'PENDING' } }),
      this.prisma.alerts.count({ where: { status: 'FAILED' } }),
      this.prisma.monitoring_domains.findMany({
        where,
        orderBy: [{ consecutive_failures: 'desc' }, { updated_at: 'desc' }],
        skip,
        take: limit,
        select: {
          id: true,
          name: true,
          active: true,
          status: true,
          current_score: true,
          current_grade: true,
          last_state: true,
          interval_hours: true,
          consecutive_failures: true,
          last_scanned_at: true,
          next_scan_at: true,
          suspended_reason: true,
          user_id: true,
          users: { select: { email: true } },
        },
      }),
      this.prisma.monitoring_domains.count({ where }),
      this.prisma.alerts.findMany({
        where: { status: { in: ['FAILED', 'PENDING'] } },
        orderBy: { created_at: 'desc' },
        take: 15,
        select: {
          id: true,
          title: true,
          severity: true,
          status: true,
          lifecycle_status: true,
          category: true,
          created_at: true,
          users: { select: { email: true } },
        },
      }),
    ]);

    return {
      summary: {
        totalMonitors,
        activeMonitors,
        failingMonitors,
        pendingAlerts,
        failedAlerts,
      },
      items: rows.map((m) => ({
        id: m.id,
        domain: m.name,
        ownerEmail: m.users.email,
        active: m.active,
        status: m.status,
        currentScore: m.current_score,
        currentGrade: m.current_grade,
        lastState: m.last_state,
        intervalHours: m.interval_hours,
        consecutiveFailures: m.consecutive_failures,
        lastScannedAt: m.last_scanned_at?.toISOString() ?? null,
        nextScanAt: m.next_scan_at?.toISOString() ?? null,
        suspendedReason: m.suspended_reason,
      })),
      recentAlerts: recentAlerts.map((a) => ({
        id: a.id,
        title: a.title,
        severity: a.severity,
        status: a.status,
        lifecycleStatus: a.lifecycle_status,
        category: a.category,
        ownerEmail: a.users?.email ?? null,
        createdAt: a.created_at.toISOString(),
      })),
      total,
      page,
      limit,
    };
  }

  async getAbuseOverview(windowHours = 24) {
    const clampedHours = windowHours === 168 ? 168 : 24;
    const since = new Date(Date.now() - clampedHours * 3600 * 1000);

    const [
      anonymousScansCount,
      anonymousFailedCount,
      topIpGroups,
      topDomainGroups,
      recentSecurityEvents,
    ] = await Promise.all([
      this.prisma.scans.count({
        where: { user_id: null, created_at: { gte: since } },
      }),
      this.prisma.scans.count({
        where: {
          user_id: null,
          status: 'FAILED',
          created_at: { gte: since },
        },
      }),
      this.prisma.scans.groupBy({
        by: ['requester_ip_hash'],
        where: {
          user_id: null,
          requester_ip_hash: { not: null },
          created_at: { gte: since },
        },
        _count: { _all: true },
        orderBy: { _count: { requester_ip_hash: 'desc' } },
        take: 10,
      }),
      this.prisma.scans.groupBy({
        by: ['normalized_domain'],
        where: {
          user_id: null,
          created_at: { gte: since },
        },
        _count: { _all: true },
        orderBy: { _count: { normalized_domain: 'desc' } },
        take: 10,
      }),
      this.prisma.audit_logs.findMany({
        where: {
          created_at: { gte: since },
          action: {
            in: [
              'auth.magic_link_blocked_policy',
              'auth.refresh_token_reuse_detected',
              'auth.magic_link_delivery_failed',
            ],
          },
        },
        orderBy: { created_at: 'desc' },
        take: 20,
        select: {
          id: true,
          action: true,
          actor_ip_hash: true,
          after: true,
          created_at: true,
        },
      }),
    ]);

    return {
      windowHours: clampedHours,
      anonymousScansCount,
      anonymousFailedCount,
      topIpHashes: topIpGroups
        .filter((g) => Boolean(g.requester_ip_hash))
        .map((g) => ({
          ipHash: g.requester_ip_hash as string,
          scanCount: g._count._all,
        })),
      topDomains: topDomainGroups.map((g) => ({
        domain: g.normalized_domain,
        scanCount: g._count._all,
      })),
      recentSecurityEvents: recentSecurityEvents.map((e) => ({
        id: e.id,
        action: e.action,
        actorIpHash: e.actor_ip_hash,
        details: e.after,
        createdAt: e.created_at.toISOString(),
      })),
    };
  }
}
