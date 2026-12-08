import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  async getOverview(window?: '24h' | '7d' | '30d' | 'all') {
    const [
      totalUsers,
      totalOrganisations,
      totalDomains,
      verifiedDomains,
      totalScans,
      activeMonitors,
      pendingAlerts,
    ] = await Promise.all([
      this.prisma.users.count({ where: { deleted_at: null } }),
      this.prisma.organisations.count({ where: { deleted_at: null } }),
      this.prisma.domains.count({ where: { deleted_at: null } }),
      this.prisma.domains.count({
        where: { deleted_at: null, verified_at: { not: null } },
      }),
      this.prisma.scans.count(),
      this.prisma.monitoring_domains.count({
        where: { active: true },
      }),
      this.prisma.alerts.count({ where: { status: 'PENDING' } }),
    ]);

    const base = {
      totalUsers,
      totalOrganisations,
      totalDomains,
      verifiedDomains,
      totalScans,
      activeMonitors,
      pendingAlerts,
    };

    if (!window) {
      return base;
    }

    const windowMs: Record<'24h' | '7d' | '30d', number> = {
      '24h': 24 * 3600 * 1000,
      '7d': 7 * 24 * 3600 * 1000,
      '30d': 30 * 24 * 3600 * 1000,
    };
    const since =
      window === 'all' ? undefined : new Date(Date.now() - windowMs[window]);
    const createdAtFilter = since ? { created_at: { gte: since } } : {};

    const [windowScans, windowFailedScans, windowNewUsers, lastScheduledScan] =
      await Promise.all([
        this.prisma.scans.count({ where: createdAtFilter }),
        this.prisma.scans.count({
          where: { ...createdAtFilter, status: 'FAILED' },
        }),
        this.prisma.users.count({
          where: { deleted_at: null, ...createdAtFilter },
        }),
        this.prisma.scans.findFirst({
          where: {
            source: 'MONITOR',
            status: { in: ['COMPLETE', 'PARTIAL'] },
          },
          orderBy: { completed_at: 'desc' },
          select: { completed_at: true },
        }),
      ]);

    return {
      ...base,
      window,
      windowScans,
      windowFailedScans,
      windowNewUsers,
      lastMonitoringRunAt: lastScheduledScan?.completed_at?.toISOString() ?? null,
    };
  }

  async listUsers(
    page = 1,
    limit = 20,
    search?: string,
    role?: 'USER' | 'ADMIN',
  ) {
    const skip = (page - 1) * limit;
    const where: Prisma.usersWhereInput = {
      deleted_at: null,
      ...(role ? { role } : {}),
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

    const [rows, total] = await Promise.all([
      this.prisma.users.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip,
        take: limit,
        select: {
          id: true,
          email: true,
          name: true,
          company_name: true,
          role: true,
          email_verified_at: true,
          last_login_at: true,
          created_at: true,
          _count: {
            select: { organisation_members: true },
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
        emailVerifiedAt: u.email_verified_at?.toISOString() ?? null,
        lastLoginAt: u.last_login_at?.toISOString() ?? null,
        createdAt: u.created_at.toISOString(),
        organisationCount: u._count.organisation_members,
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
  ) {
    if (targetUserId === actorUserId && role !== 'ADMIN') {
      throw new BadRequestException(
        'You cannot demote your own admin account.',
      );
    }

    const existing = await this.prisma.users.findFirst({
      where: { id: targetUserId, deleted_at: null },
      select: { id: true, role: true },
    });
    if (!existing) {
      throw new NotFoundException('User not found.');
    }

    if (existing.role === 'ADMIN' && role !== 'ADMIN') {
      const adminCount = await this.prisma.users.count({
        where: { deleted_at: null, role: 'ADMIN' },
      });
      if (adminCount <= 1) {
        throw new BadRequestException('Cannot remove the last platform admin.');
      }
    }

    const trimmedReason = reason?.trim();
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.users.update({
        where: { id: targetUserId },
        data: { role },
        select: { id: true, email: true, role: true },
      });

      await tx.audit_logs.create({
        data: {
          actor_user_id: actorUserId,
          action: 'admin.user_role_updated',
          entity_type: 'user',
          entity_id: targetUserId,
          before: { role: existing.role },
          after: trimmedReason ? { role, reason: trimmedReason } : { role },
        },
      });

      return row;
    });

    return updated;
  }

  async getUserDetail(userId: string, actorUserId?: string) {
    const now = new Date();
    const user = await this.prisma.users.findFirst({
      where: { id: userId, deleted_at: null },
      select: {
        id: true,
        email: true,
        name: true,
        company_name: true,
        role: true,
        email_verified_at: true,
        last_login_at: true,
        created_at: true,
        organisation_members: {
          where: { organisations: { deleted_at: null } },
          select: {
            id: true,
            role: true,
            organisations: { select: { id: true, name: true } },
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
        data: {
          actor_user_id: actorUserId,
          action: 'admin.user_viewed',
          entity_type: 'user',
          entity_id: userId,
        },
      });
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      companyName: user.company_name,
      role: user.role,
      emailVerifiedAt: user.email_verified_at?.toISOString() ?? null,
      lastLoginAt: user.last_login_at?.toISOString() ?? null,
      createdAt: user.created_at.toISOString(),
      organisations: user.organisation_members.map((m) => ({
        organisationId: m.organisations.id,
        name: m.organisations.name,
        role: m.role,
      })),
      activeSessions: user.sessions.map((s) => ({
        id: s.id,
        userAgent: s.user_agent,
        createdAt: s.created_at.toISOString(),
        lastSeenAt: s.last_seen_at?.toISOString() ?? null,
        expiresAt: s.expires_at.toISOString(),
      })),
    };
  }

  async revokeUserSessions(
    userId: string,
    actorUserId: string,
    reason?: string,
  ) {
    const existing = await this.prisma.users.findFirst({
      where: { id: userId, deleted_at: null },
      select: { id: true },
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
        data: {
          actor_user_id: actorUserId,
          action: 'admin.user_sessions_revoked',
          entity_type: 'user',
          entity_id: userId,
          after: {
            revokedCount: res.count,
            ...(trimmedReason ? { reason: trimmedReason } : {}),
          },
        },
      });

      return res.count;
    });

    return { userId, revokedCount };
  }

  async listOrganisations(page = 1, limit = 20, search?: string) {
    const skip = (page - 1) * limit;
    const now = new Date();
    const where: Prisma.organisationsWhereInput = {
      deleted_at: null,
      ...(search?.trim()
        ? { name: { contains: search.trim(), mode: 'insensitive' } }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.organisations.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip,
        take: limit,
        select: {
          id: true,
          name: true,
          created_at: true,
          _count: {
            select: {
              organisation_members: {
                where: { users: { deleted_at: null } },
              },
              organisation_invitations: {
                where: {
                  accepted_at: null,
                  revoked_at: null,
                  expires_at: { gt: now },
                },
              },
              domains: {
                where: { deleted_at: null },
              },
              scans: true,
            },
          },
        },
      }),
      this.prisma.organisations.count({ where }),
    ]);

    return {
      items: rows.map((o) => ({
        id: o.id,
        name: o.name,
        createdAt: o.created_at.toISOString(),
        memberCount: o._count.organisation_members,
        pendingInviteCount: o._count.organisation_invitations,
        domainCount: o._count.domains,
        scanCount: o._count.scans,
      })),
      total,
      page,
      limit,
    };
  }

  async getOrganisationDetail(organisationId: string, actorUserId?: string) {
    const now = new Date();
    const org = await this.prisma.organisations.findFirst({
      where: { id: organisationId, deleted_at: null },
      select: {
        id: true,
        name: true,
        created_at: true,
        organisation_members: {
          where: { users: { deleted_at: null } },
          orderBy: { created_at: 'asc' },
          select: {
            id: true,
            role: true,
            created_at: true,
            users: {
              select: { id: true, email: true, name: true },
            },
          },
        },
        organisation_invitations: {
          where: {
            accepted_at: null,
            revoked_at: null,
            expires_at: { gt: now },
          },
          orderBy: { created_at: 'desc' },
          select: {
            id: true,
            email: true,
            role: true,
            expires_at: true,
          },
        },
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
      },
    });

    if (!org) {
      throw new NotFoundException('Organisation not found.');
    }

    if (actorUserId) {
      await this.prisma.audit_logs.create({
        data: {
          actor_user_id: actorUserId,
          organisation_id: org.id,
          action: 'admin.organisation_viewed',
          entity_type: 'organisation',
          entity_id: org.id,
        },
      });
    }

    return {
      id: org.id,
      name: org.name,
      createdAt: org.created_at.toISOString(),
      members: org.organisation_members.map((m) => ({
        id: m.id,
        userId: m.users.id,
        email: m.users.email,
        name: m.users.name,
        role: m.role,
        joinedAt: m.created_at.toISOString(),
      })),
      pendingInvites: org.organisation_invitations.map((inv) => ({
        id: inv.id,
        email: inv.email,
        role: inv.role,
        expiresAt: inv.expires_at.toISOString(),
      })),
      domains: org.domains.map((d) => ({
        id: d.id,
        name: d.name,
        verifiedAt: d.verified_at?.toISOString() ?? null,
        currentScore: d.current_score,
        currentGrade: d.current_grade,
      })),
    };
  }

  async listScans(
    page = 1,
    limit = 20,
    search?: string,
    status?: 'QUEUED' | 'RUNNING' | 'COMPLETE' | 'PARTIAL' | 'FAILED',
    scope?: 'anonymous' | 'organisation',
  ) {
    const skip = (page - 1) * limit;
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
      ...(scope === 'anonymous'
        ? { organisation_id: null }
        : scope === 'organisation'
          ? { organisation_id: { not: null } }
          : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.scans.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip,
        take: limit,
        select: {
          id: true,
          normalized_domain: true,
          status: true,
          score_total: true,
          grade: true,
          rules_version: true,
          organisation_id: true,
          failure_reason: true,
          completed_at: true,
          created_at: true,
          organisations: {
            select: { name: true },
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
        isAnonymous: s.organisation_id === null,
        organisationName: s.organisations?.name ?? null,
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
        organisation_id: true,
        started_at: true,
        completed_at: true,
        created_at: true,
        organisations: { select: { name: true } },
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
        data: {
          actor_user_id: actorUserId,
          organisation_id: scan.organisation_id,
          action: 'admin.scan_viewed',
          entity_type: 'scan',
          entity_id: scan.id,
        },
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
      organisationId: scan.organisation_id,
      organisationName: scan.organisations?.name ?? null,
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

    const [rows, total, distinctActions, distinctEntities] = await Promise.all([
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
          organisation_id: true,
          before: true,
          after: true,
          created_at: true,
          users: {
            select: { email: true },
          },
        },
      }),
      this.prisma.audit_logs.count({ where }),
      this.prisma.audit_logs.findMany({
        distinct: ['action'],
        select: { action: true },
        orderBy: { action: 'asc' },
      }),
      this.prisma.audit_logs.findMany({
        distinct: ['entity_type'],
        select: { entity_type: true },
        orderBy: { entity_type: 'asc' },
      }),
    ]);

    return {
      items: rows.map((a) => ({
        id: a.id,
        action: a.action,
        entityType: a.entity_type,
        entityId: a.entity_id,
        organisationId: a.organisation_id,
        before: a.before,
        after: a.after,
        actorEmail: a.users?.email ?? null,
        createdAt: a.created_at.toISOString(),
      })),
      availableActions: distinctActions.map((d) => d.action),
      availableEntityTypes: distinctEntities.map((d) => d.entity_type),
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
          organisation_id: true,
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
          organisations: { select: { name: true } },
        },
      }),
    ]);

    const orgIds = Array.from(new Set(rows.map((m) => m.organisation_id)));
    const orgs =
      orgIds.length > 0
        ? await this.prisma.organisations.findMany({
            where: { id: { in: orgIds } },
            select: { id: true, name: true },
          })
        : [];
    const orgNameById = new Map(orgs.map((o) => [o.id, o.name]));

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
        organisationName: orgNameById.get(m.organisation_id) ?? 'Unknown',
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
        organisationName: a.organisations.name,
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
        where: { organisation_id: null, created_at: { gte: since } },
      }),
      this.prisma.scans.count({
        where: {
          organisation_id: null,
          status: 'FAILED',
          created_at: { gte: since },
        },
      }),
      this.prisma.scans.groupBy({
        by: ['requester_ip_hash'],
        where: {
          organisation_id: null,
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
          organisation_id: null,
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
