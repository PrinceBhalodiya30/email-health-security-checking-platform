import { InjectQueue } from '@nestjs/bullmq';
import { disableDeletedScopeDependents } from '../../domains/application/domain-deletion-cleanup';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  EMAIL_PROVIDER,
  EmailProvider,
} from '../../../infrastructure/email/email-provider.interface';
import { NoopEmailAdapter } from '../../../infrastructure/email/noop-email.adapter';
import { PostmarkEmailAdapter } from '../../../infrastructure/email/postmark-email.adapter';
import { SmtpEmailAdapter } from '../../../infrastructure/email/smtp-email.adapter';
import { UnconfiguredEmailAdapter } from '../../../infrastructure/email/unconfigured-email.adapter';
import { QueueHealthService } from '../../../infrastructure/queue/queue-health.service';
import {
  PUBLIC_SCAN_JOBS,
  PUBLIC_SCANS_QUEUE,
  WORKER_HEARTBEAT_KEY_PREFIX,
  WORKER_HEARTBEAT_TTL_SECONDS,
} from '../../../infrastructure/queue/queue.constants';
import { RunPublicScanPayload } from '../../../infrastructure/queue/queue.types';
import { RedisService } from '../../../infrastructure/redis/redis.service';
import { DmarcService } from '../../dmarc/application/dmarc.service';
import { NotificationsService } from '../../notifications/application/notifications.service';
import {
  AdminDeleteDomainDto,
  AdminDmarcImportsQueryDto,
  AdminDomainsQueryDto,
  AdminNotificationLogsQueryDto,
  AdminWindow,
} from '../presentation/dto/admin-ops.dto';
import { AdminAuditContext, adminAuditData } from './admin-audit';
import { withAuditContext } from '../../../common/audit/with-audit-context';
import { buildJobPayload } from '../../../infrastructure/queue/job-payload';

const WINDOW_MS: Record<Exclude<AdminWindow, 'all'>, number> = {
  '24h': 24 * 3600 * 1000,
  '7d': 7 * 24 * 3600 * 1000,
  '30d': 30 * 24 * 3600 * 1000,
};

function since(window: AdminWindow): Date | undefined {
  return window === 'all'
    ? undefined
    : new Date(Date.now() - WINDOW_MS[window]);
}

function paginate(page: number, limit: number) {
  return { skip: (page - 1) * limit, take: limit };
}

export type EmailProviderKind = 'postmark' | 'smtp' | 'noop' | 'unconfigured';

export interface EmailProviderStatus {
  provider: EmailProviderKind;
  /** True only when real mail can leave the platform. */
  configured: boolean;
  /** Human readable; never contains secrets or addresses. */
  detail: string;
}

export interface WorkerStatus {
  id: string;
  hostname: string | null;
  pid: number | null;
  startedAt: string | null;
  lastHeartbeatAt: string | null;
  ageSeconds: number | null;
  uptimeSeconds: number | null;
  version: string | null;
  alive: boolean;
}

/**
 * Admin operations: domain management, retries, delivery logs, DMARC admin and
 * system health. Every write runs in a transaction with an audit row, and
 * every method is reachable only through the ADMIN-guarded controller.
 */
/** Nulls last so unscored/never-scanned domains never lead a sort; id keeps paging stable. */
function domainOrderBy(
  sort:
    'name' | 'current_score' | 'last_scanned_at' | 'created_at' = 'created_at',
  order: 'asc' | 'desc' = 'desc',
): Prisma.domainsOrderByWithRelationInput[] {
  if (sort === 'current_score' || sort === 'last_scanned_at') {
    return [{ [sort]: { sort: order, nulls: 'last' } }, { id: 'asc' }];
  }
  return [{ [sort]: order }, { id: 'asc' }];
}

@Injectable()
export class AdminOperationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Optional() private readonly queueHealth?: QueueHealthService,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly dmarc?: DmarcService,
    @Optional()
    @InjectQueue(PUBLIC_SCANS_QUEUE)
    private readonly publicScansQueue?: Queue<RunPublicScanPayload>,
    @Optional()
    @Inject(EMAIL_PROVIDER)
    private readonly emailProvider?: EmailProvider,
  ) {}

  // ---------------------------------------------------------------- domains

  async listDomains(query: AdminDomainsQueryDto) {
    const and: Prisma.domainsWhereInput[] = [{ deleted_at: null }];
    if (query.search) {
      and.push({
        OR: [
          { name: { contains: query.search, mode: 'insensitive' } },
          { users: { email: { contains: query.search, mode: 'insensitive' } } },
        ],
      });
    }
    if (query.verified === 'true') and.push({ verified_at: { not: null } });
    if (query.verified === 'false') and.push({ verified_at: null });
    if (query.monitoring === 'true') {
      and.push({
        monitoring_domains_monitoring_domains_domain_idTodomains: {
          some: { active: true },
        },
      });
    }
    if (query.monitoring === 'false') {
      and.push({
        monitoring_domains_monitoring_domains_domain_idTodomains: {
          none: { active: true },
        },
      });
    }
    if (query.failing === 'true') {
      and.push({
        monitoring_domains_monitoring_domains_domain_idTodomains: {
          some: { consecutive_failures: { gt: 0 } },
        },
      });
    }
    const where: Prisma.domainsWhereInput = { AND: and };

    const [total, rows] = await Promise.all([
      this.prisma.domains.count({ where }),
      this.prisma.domains.findMany({
        where,
        orderBy: domainOrderBy(query.sort, query.order),
        ...paginate(query.page, query.limit),
        select: {
          id: true,
          name: true,
          verified_at: true,
          verification_status: true,
          current_score: true,
          current_grade: true,
          last_scanned_at: true,
          created_at: true,
          workspace_id: true,
          users: { select: { id: true, email: true } },
          monitoring_domains_monitoring_domains_domain_idTodomains: {
            select: {
              active: true,
              status: true,
              consecutive_failures: true,
              suspended_reason: true,
            },
          },
        },
      }),
    ]);

    return {
      page: query.page,
      limit: query.limit,
      total,
      items: rows.map((d) => {
        const monitor =
          d.monitoring_domains_monitoring_domains_domain_idTodomains[0] ?? null;
        return {
          id: d.id,
          name: d.name,
          verified: d.verified_at !== null,
          verificationStatus: d.verification_status,
          score: d.current_score,
          grade: d.current_grade,
          lastScannedAt: d.last_scanned_at?.toISOString() ?? null,
          createdAt: d.created_at.toISOString(),
          workspaceId: d.workspace_id,
          owner: d.users ? { id: d.users.id, email: d.users.email } : null,
          monitoring: monitor
            ? {
                active: monitor.active,
                status: monitor.status,
                consecutiveFailures: monitor.consecutive_failures,
                suspendedReason: monitor.suspended_reason,
              }
            : null,
        };
      }),
    };
  }

  async getDomain(
    domainId: string,
    actorUserId: string,
    ctx?: AdminAuditContext,
  ) {
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, deleted_at: null },
      select: {
        id: true,
        name: true,
        verified_at: true,
        verification_status: true,
        verification_failure_count: true,
        dns_provider: true,
        mail_provider: true,
        current_score: true,
        current_grade: true,
        last_scanned_at: true,
        created_at: true,
        workspace_id: true,
        users: { select: { id: true, email: true } },
        monitoring_domains_monitoring_domains_domain_idTodomains: {
          select: {
            id: true,
            active: true,
            status: true,
            interval_hours: true,
            consecutive_failures: true,
            suspended_at: true,
            suspended_reason: true,
            next_scan_at: true,
            last_scanned_at: true,
          },
        },
        scans_scans_domain_idTodomains: {
          orderBy: { created_at: 'desc' },
          take: 10,
          select: {
            id: true,
            status: true,
            source: true,
            score_total: true,
            grade: true,
            created_at: true,
          },
        },
      },
    });
    if (!domain) {
      throw new NotFoundException('Domain not found.');
    }
    await this.prisma.audit_logs.create({
      data: withAuditContext(
        adminAuditData(
          {
            actorUserId,
            action: 'admin.domain_viewed',
            entityType: 'domain',
            entityId: domainId,
          },
          ctx,
        ),
      ),
    });
    return {
      id: domain.id,
      name: domain.name,
      verified: domain.verified_at !== null,
      verificationStatus: domain.verification_status,
      verificationFailureCount: domain.verification_failure_count,
      dnsProvider: domain.dns_provider,
      mailProvider: domain.mail_provider,
      score: domain.current_score,
      grade: domain.current_grade,
      lastScannedAt: domain.last_scanned_at?.toISOString() ?? null,
      createdAt: domain.created_at.toISOString(),
      workspaceId: domain.workspace_id,
      owner: domain.users,
      monitoring:
        domain.monitoring_domains_monitoring_domains_domain_idTodomains.map(
          (m) => ({
            id: m.id,
            active: m.active,
            status: m.status,
            intervalHours: m.interval_hours,
            consecutiveFailures: m.consecutive_failures,
            suspendedAt: m.suspended_at?.toISOString() ?? null,
            suspendedReason: m.suspended_reason,
            nextScanAt: m.next_scan_at?.toISOString() ?? null,
            lastScannedAt: m.last_scanned_at?.toISOString() ?? null,
          }),
        ),
      recentScans: domain.scans_scans_domain_idTodomains.map((s) => ({
        id: s.id,
        status: s.status,
        source: s.source,
        score: s.score_total,
        grade: s.grade,
        createdAt: s.created_at.toISOString(),
      })),
    };
  }

  /**
   * Audited removal: soft-deletes the domain (history is kept for audit) and
   * stops monitoring so no further scans or alerts are produced. Requires a
   * written reason and the domain name typed back.
   */
  async removeDomain(
    domainId: string,
    actorUserId: string,
    input: AdminDeleteDomainDto,
    ctx?: AdminAuditContext,
  ) {
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, deleted_at: null },
      select: { id: true, name: true, user_id: true, verified_at: true },
    });
    if (!domain) {
      throw new NotFoundException('Domain not found.');
    }
    if (
      domain.name.toLowerCase() !== input.confirmDomain.trim().toLowerCase()
    ) {
      throw new BadRequestException(
        'Confirmation does not match the domain being removed.',
      );
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.domains.updateMany({
        where: { id: domainId, deleted_at: null },
        data: { deleted_at: now, updated_at: now },
      });
      if (res.count === 0) {
        throw new NotFoundException('Domain not found.');
      }
      await tx.monitoring_domains.updateMany({
        where: { domain_id: domainId },
        data: {
          active: false,
          status: 'PAUSED',
          suspended_at: now,
          suspended_reason: 'ADMIN_REMOVED',
        },
      });
      await disableDeletedScopeDependents(tx, { domainIds: [domainId] }, now);
      await tx.audit_logs.create({
        data: withAuditContext(
          adminAuditData(
            {
              actorUserId,
              action: 'admin.domain_removed',
              entityType: 'domain',
              entityId: domainId,
              before: {
                name: domain.name,
                ownerUserId: domain.user_id,
                verified: domain.verified_at !== null,
              },
              after: { reason: input.reason.trim() },
            },
            ctx,
          ),
        ),
      });
    });
    return { domainId, removed: true as const };
  }

  /** Abuse action: stop monitoring a domain without deleting it. */
  async suspendDomainMonitoring(
    domainId: string,
    actorUserId: string,
    reason: string,
    ctx?: AdminAuditContext,
  ) {
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, deleted_at: null },
      select: { id: true },
    });
    if (!domain) {
      throw new NotFoundException('Domain not found.');
    }
    const now = new Date();
    const affected = await this.prisma.$transaction(async (tx) => {
      const res = await tx.monitoring_domains.updateMany({
        where: { domain_id: domainId, active: true },
        data: {
          active: false,
          status: 'PAUSED',
          suspended_at: now,
          suspended_reason: 'ADMIN_ABUSE',
        },
      });
      await tx.audit_logs.create({
        data: withAuditContext(
          adminAuditData(
            {
              actorUserId,
              action: 'admin.domain_monitoring_suspended',
              entityType: 'domain',
              entityId: domainId,
              after: { reason: reason.trim(), monitorsPaused: res.count },
            },
            ctx,
          ),
        ),
      });
      return res.count;
    });
    return { domainId, monitorsPaused: affected };
  }

  /**
   * Reverses suspendDomainMonitoring. Only monitors that an admin suspended
   * for abuse (suspended_reason ADMIN_ABUSE) are resumed; owner-paused,
   * user-suspended or verification-revoked monitors are left alone. A repeat
   * call finds nothing to resume and answers 409, so it is safe to retry.
   */
  async resumeDomainMonitoring(
    domainId: string,
    actorUserId: string,
    reason: string,
    ctx?: AdminAuditContext,
  ) {
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, deleted_at: null },
      select: { id: true },
    });
    if (!domain) {
      throw new NotFoundException('Domain not found.');
    }
    const now = new Date();
    const resumed = await this.prisma.$transaction(async (tx) => {
      const monitors = await tx.monitoring_domains.findMany({
        where: {
          domain_id: domainId,
          active: false,
          suspended_reason: 'ADMIN_ABUSE',
        },
        select: { id: true, baseline_scan_id: true },
      });
      if (monitors.length === 0) {
        throw new ConflictException(
          'Monitoring for this domain was not suspended by an admin.',
        );
      }
      let count = 0;
      for (const monitor of monitors) {
        const res = await tx.monitoring_domains.updateMany({
          where: {
            id: monitor.id,
            active: false,
            suspended_reason: 'ADMIN_ABUSE',
          },
          data: {
            active: true,
            status: monitor.baseline_scan_id
              ? 'ACTIVE'
              : 'PENDING_INITIAL_SCAN',
            next_scan_at: now,
            suspended_at: null,
            suspended_reason: null,
          },
        });
        count += res.count;
      }
      await tx.audit_logs.create({
        data: withAuditContext(
          adminAuditData(
            {
              actorUserId,
              action: 'admin.domain_monitoring_resumed',
              entityType: 'domain',
              entityId: domainId,
              after: { reason: reason.trim(), monitorsResumed: count },
            },
            ctx,
          ),
        ),
      });
      return count;
    });
    return { domainId, monitorsResumed: resumed };
  }

  /** Abuse action: revoke a domain's verified ownership claim. */
  async revokeDomainVerification(
    domainId: string,
    actorUserId: string,
    reason: string,
    ctx?: AdminAuditContext,
  ) {
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, deleted_at: null },
      select: { id: true, verified_at: true },
    });
    if (!domain) {
      throw new NotFoundException('Domain not found.');
    }
    if (!domain.verified_at) {
      throw new ConflictException('Domain is not verified.');
    }
    const now = new Date();
    const previouslyVerifiedAt = domain.verified_at.toISOString();
    await this.prisma.$transaction(async (tx) => {
      await tx.domains.update({
        where: { id: domainId },
        data: {
          verified_at: null,
          verification_status: 'FAILED',
          updated_at: now,
        },
      });
      await tx.monitoring_domains.updateMany({
        where: { domain_id: domainId, active: true },
        data: {
          active: false,
          status: 'PAUSED',
          suspended_at: now,
          suspended_reason: 'ADMIN_VERIFICATION_REVOKED',
        },
      });
      await tx.audit_logs.create({
        data: withAuditContext(
          adminAuditData(
            {
              actorUserId,
              action: 'admin.domain_verification_revoked',
              entityType: 'domain',
              entityId: domainId,
              before: { verifiedAt: previouslyVerifiedAt },
              after: { reason: reason.trim() },
            },
            ctx,
          ),
        ),
      });
    });
    return { domainId, verified: false as const };
  }

  // ------------------------------------------------------------ scans/queues

  /**
   * Re-queues a FAILED website/API scan. FAILED -> QUEUED is a guarded update,
   * so concurrent clicks enqueue at most once; the new BullMQ jobId is unique
   * so the retained failed job cannot swallow it. Monitor scans are retried
   * through monitoring, and expired anonymous scans cannot be resurrected.
   */
  async retryScan(
    scanId: string,
    actorUserId: string,
    reason?: string,
    ctx?: AdminAuditContext,
  ) {
    if (!this.publicScansQueue) {
      throw new ServiceUnavailableException('Scan queue is unavailable.');
    }
    const scan = await this.prisma.scans.findUnique({
      where: { id: scanId },
      select: {
        id: true,
        status: true,
        source: true,
        normalized_domain: true,
        correlation_id: true,
        expires_at: true,
      },
    });
    if (!scan) {
      throw new NotFoundException('Scan not found.');
    }
    if (scan.status !== 'FAILED') {
      throw new ConflictException(
        `Only FAILED scans can be retried; this scan is ${scan.status}.`,
      );
    }
    if (scan.source !== 'WEB' && scan.source !== 'API') {
      throw new ConflictException(
        'Monitor and partner scans cannot be retried here; use the monitoring run-now action.',
      );
    }
    if (scan.expires_at && scan.expires_at.getTime() <= Date.now()) {
      throw new ConflictException(
        'This scan has expired and cannot be retried.',
      );
    }

    const claimed = await this.prisma.scans.updateMany({
      where: { id: scanId, status: 'FAILED' },
      data: {
        status: 'QUEUED',
        failure_reason: null,
        started_at: null,
        completed_at: null,
      },
    });
    if (claimed.count === 0) {
      throw new ConflictException('Scan is already being retried.');
    }

    const retryKey = randomUUID();
    const payload: RunPublicScanPayload = buildJobPayload(
      {
        scanId: scan.id,
        normalizedDomain: scan.normalized_domain,
        idempotencyKey: `public-scan-${scan.id}`,
      },
      // Keep the scan's own id so the retry stays linked to its original request.
      { correlationId: scan.correlation_id },
    );
    try {
      await this.publicScansQueue.add(
        PUBLIC_SCAN_JOBS.RUN_PUBLIC_SCAN,
        payload,
        {
          jobId: `public-scan-${scan.id}-retry-${retryKey}`,
        },
      );
    } catch {
      // Put it back so the admin can try again; nothing was enqueued.
      await this.prisma.scans.updateMany({
        where: { id: scanId, status: 'QUEUED' },
        data: {
          status: 'FAILED',
          failure_reason: 'Retry could not be queued',
          completed_at: new Date(),
        },
      });
      throw new ServiceUnavailableException(
        'The scan queue is unavailable. Try again shortly.',
      );
    }
    await this.prisma.audit_logs.create({
      data: withAuditContext(
        adminAuditData(
          {
            actorUserId,
            action: 'admin.scan_retried',
            entityType: 'scan',
            entityId: scanId,
            after: reason?.trim() ? { reason: reason.trim() } : {},
          },
          ctx,
        ),
      ),
    });
    return { scanId, status: 'QUEUED' as const };
  }

  async retryQueueJob(
    queueName: string,
    jobId: string,
    actorUserId: string,
    ctx?: AdminAuditContext,
  ) {
    if (!this.queueHealth) {
      throw new ServiceUnavailableException('Queue health is unavailable.');
    }
    const result = await this.queueHealth.retryFailedJob(queueName, jobId);
    await this.prisma.audit_logs.create({
      data: withAuditContext(
        adminAuditData(
          {
            actorUserId,
            action: 'admin.queue_job_retried',
            entityType: 'queue_job',
            entityId: `${queueName}:${jobId}`,
            after: { queueName, jobName: result.name },
          },
          ctx,
        ),
      ),
    });
    return result;
  }

  /** Queue counters plus scan runtime figures for the last 24 hours. */
  async getQueuePerformance() {
    const health = this.queueHealth
      ? await this.queueHealth.getAllQueuesHealth(25)
      : { redisConnected: false, queues: [] };
    const [stats, byStatus] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{ avg_seconds: number | null; p95_seconds: number | null }>
      >`
        SELECT
          AVG(EXTRACT(EPOCH FROM (completed_at - started_at)))::float AS avg_seconds,
          PERCENTILE_CONT(0.95) WITHIN GROUP (
            ORDER BY EXTRACT(EPOCH FROM (completed_at - started_at))
          )::float AS p95_seconds
        FROM scans
        WHERE status IN ('COMPLETE', 'PARTIAL')
          AND started_at IS NOT NULL AND completed_at IS NOT NULL
          AND created_at >= now() - interval '24 hours'`,
      this.prisma.scans.groupBy({
        by: ['status'],
        where: { created_at: { gte: new Date(Date.now() - 24 * 3600 * 1000) } },
        _count: { _all: true },
      }),
    ]);
    const round = (n: number | null | undefined) =>
      typeof n === 'number' ? Math.round(n * 10) / 10 : null;
    return {
      ...health,
      scans24h: {
        avgDurationSeconds: round(stats[0]?.avg_seconds),
        p95DurationSeconds: round(stats[0]?.p95_seconds),
        byStatus: Object.fromEntries(
          byStatus.map((r) => [r.status, r._count._all]),
        ),
      },
    };
  }

  // ----------------------------------------------------------- notifications

  async listNotificationLogs(query: AdminNotificationLogsQueryDto) {
    const where: Prisma.notification_logsWhereInput = {
      ...(query.channel ? { channel: query.channel } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.userId ? { user_id: query.userId } : {}),
      ...(query.domainId ? { alerts: { domain_id: query.domainId } } : {}),
      ...(query.from || query.to
        ? {
            created_at: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
      ...(query.search
        ? {
            OR: [
              { subject: { contains: query.search, mode: 'insensitive' } },
              { email: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [total, rows, byStatus] = await Promise.all([
      this.prisma.notification_logs.count({ where }),
      this.prisma.notification_logs.findMany({
        where,
        orderBy: { created_at: 'desc' },
        ...paginate(query.page, query.limit),
        select: {
          id: true,
          channel: true,
          template: true,
          subject: true,
          status: true,
          error: true,
          sent_at: true,
          created_at: true,
          alert_id: true,
          user_id: true,
          email: true,
        },
      }),
      this.prisma.notification_logs.groupBy({
        by: ['status'],
        where,
        _count: { _all: true },
      }),
    ]);
    return {
      page: query.page,
      limit: query.limit,
      total,
      byStatus: Object.fromEntries(
        byStatus.map((r) => [r.status, r._count._all]),
      ),
      items: rows.map((r) => ({
        id: r.id,
        channel: r.channel,
        template: r.template,
        subject: r.subject,
        status: r.status,
        error: r.error,
        sentAt: r.sent_at?.toISOString() ?? null,
        createdAt: r.created_at.toISOString(),
        alertId: r.alert_id,
        userId: r.user_id,
        // Webhook channels store a placeholder, never a URL; show the
        // address only for email deliveries.
        recipient: r.channel === 'EMAIL' ? r.email : null,
        retryable: r.status === 'FAILED',
      })),
    };
  }

  async retryNotification(
    logId: string,
    actorUserId: string,
    ctx?: AdminAuditContext,
  ) {
    if (!this.notifications) {
      throw new ServiceUnavailableException('Notifications are unavailable.');
    }
    const result = await this.notifications.retryNotificationLog(logId);
    await this.prisma.audit_logs.create({
      data: withAuditContext(
        adminAuditData(
          {
            actorUserId,
            action: 'admin.notification_retried',
            entityType: 'notification_log',
            entityId: logId,
            after: { channel: result.channel },
          },
          ctx,
        ),
      ),
    });
    return result;
  }

  // ------------------------------------------------------------ system health

  getEmailProviderStatus(): EmailProviderStatus {
    const p = this.emailProvider;
    if (p instanceof PostmarkEmailAdapter) {
      const hasToken =
        (this.config.get<string>('POSTMARK_SERVER_TOKEN', '') ?? '').trim()
          .length > 0;
      return {
        provider: 'postmark',
        configured: hasToken,
        detail: hasToken
          ? 'Postmark server token is set.'
          : 'Postmark selected but no server token is set.',
      };
    }
    if (p instanceof SmtpEmailAdapter) {
      return {
        provider: 'smtp',
        configured: true,
        detail: 'SMTP host is configured.',
      };
    }
    if (p instanceof UnconfiguredEmailAdapter) {
      return {
        provider: 'unconfigured',
        configured: false,
        detail:
          'No email provider is configured: magic-link login emails and alerts are NOT being delivered.',
      };
    }
    if (p instanceof NoopEmailAdapter) {
      return {
        provider: 'noop',
        configured: false,
        detail: 'Development no-op adapter: emails are logged, not sent.',
      };
    }
    return {
      provider: 'unconfigured',
      configured: false,
      detail: 'Email provider status is unknown.',
    };
  }

  async listWorkers(): Promise<WorkerStatus[]> {
    if (!this.redis) return [];
    try {
      const client = this.redis.getClient();
      const keys: string[] = [];
      let cursor = '0';
      let guard = 0;
      do {
        const [next, batch] = await client.scan(
          cursor,
          'MATCH',
          `${WORKER_HEARTBEAT_KEY_PREFIX}*`,
          'COUNT',
          100,
        );
        cursor = next;
        keys.push(...batch);
        guard += 1;
      } while (cursor !== '0' && guard < 50 && keys.length < 100);
      if (keys.length === 0) return [];
      const values = await client.mget(keys);
      const now = Date.now();
      return values
        .map((raw, i): WorkerStatus | null => {
          if (!raw) return null;
          try {
            const hb = JSON.parse(raw) as Record<string, unknown>;
            const last =
              typeof hb.lastHeartbeatAt === 'string'
                ? hb.lastHeartbeatAt
                : null;
            const ageSeconds = last
              ? Math.max(0, Math.round((now - Date.parse(last)) / 1000))
              : null;
            return {
              id: typeof hb.id === 'string' ? hb.id : keys[i],
              hostname: typeof hb.hostname === 'string' ? hb.hostname : null,
              pid: typeof hb.pid === 'number' ? hb.pid : null,
              startedAt: typeof hb.startedAt === 'string' ? hb.startedAt : null,
              lastHeartbeatAt: last,
              ageSeconds,
              uptimeSeconds:
                typeof hb.uptimeSeconds === 'number' ? hb.uptimeSeconds : null,
              version: typeof hb.version === 'string' ? hb.version : null,
              alive:
                ageSeconds !== null &&
                ageSeconds <= WORKER_HEARTBEAT_TTL_SECONDS,
            };
          } catch {
            return null;
          }
        })
        .filter((w): w is WorkerStatus => w !== null);
    } catch {
      return [];
    }
  }

  async getSystemHealth() {
    const startedPing = Date.now();
    const redisOk = this.redis ? await this.redis.ping() : false;
    const redisLatencyMs = redisOk ? Date.now() - startedPing : null;

    const [workers, queues] = await Promise.all([
      redisOk ? this.listWorkers() : Promise.resolve([]),
      this.queueHealth && redisOk
        ? this.queueHealth.getAllQueuesHealth(5)
        : Promise.resolve({ redisConnected: false, queues: [] }),
    ]);
    const aliveWorkers = workers.filter((w) => w.alive).length;
    const schedulers = queues.queues.flatMap((q) =>
      q.schedulers.map((s) => ({ queueName: q.queueName, ...s })),
    );
    const email = this.getEmailProviderStatus();

    const problems: string[] = [];
    if (!redisOk) problems.push('Redis is unreachable.');
    if (redisOk && aliveWorkers === 0)
      problems.push('No live worker heartbeat.');
    if (!email.configured) problems.push(email.detail);
    const failedJobs = queues.queues.reduce(
      (sum, q) => sum + (q.counts.failed ?? 0),
      0,
    );
    if (failedJobs > 0) problems.push(`${failedJobs} failed queue job(s).`);

    return {
      status:
        !redisOk || aliveWorkers === 0
          ? 'DEGRADED'
          : problems.length
            ? 'WARNING'
            : 'OK',
      problems,
      redis: { connected: redisOk, latencyMs: redisLatencyMs },
      workers: { alive: aliveWorkers, total: workers.length, items: workers },
      schedulers,
      email,
      queues: queues.queues.map((q) => ({
        queueName: q.queueName,
        counts: q.counts,
        isPaused: q.isPaused,
        oldestWaitingAgeMs: q.oldestWaitingAgeMs,
      })),
    };
  }

  // -------------------------------------------------------------------- DMARC

  async getDmarcStats(window: AdminWindow = '30d') {
    const from = since(window);
    const receivedAt = from ? { received_at: { gte: from } } : {};
    const [
      byStatus,
      failures,
      storage,
      reports,
      expiringSoon,
      topFailingDomains,
    ] = await Promise.all([
      this.prisma.dmarc_report_imports.groupBy({
        by: ['status'],
        where: receivedAt,
        _count: { _all: true },
      }),
      this.prisma.dmarc_report_imports.groupBy({
        by: ['error_code'],
        where: { status: 'FAILED', ...receivedAt },
        _count: { _all: true },
      }),
      this.prisma.dmarc_report_imports.aggregate({
        _sum: { size_bytes: true },
        _count: { _all: true },
        _min: { received_at: true },
      }),
      this.prisma.dmarc_reports.count(),
      this.prisma.dmarc_report_imports.count({
        where: {
          expires_at: { lt: new Date(Date.now() + 7 * 24 * 3600 * 1000) },
        },
      }),
      this.prisma.dmarc_report_imports.groupBy({
        by: ['domain_id'],
        where: { status: 'FAILED', ...receivedAt },
        _count: { _all: true },
        orderBy: { _count: { domain_id: 'desc' } },
        take: 5,
      }),
    ]);
    const statusMap = Object.fromEntries(
      byStatus.map((r) => [r.status, r._count._all]),
    );
    return {
      window,
      importsByStatus: statusMap,
      failedImports: statusMap.FAILED ?? 0,
      duplicateImports: statusMap.DUPLICATE ?? 0,
      stuckImports:
        (statusMap.RECEIVED ?? 0) +
        (statusMap.QUEUED ?? 0) +
        (statusMap.PROCESSING ?? 0),
      failuresByErrorCode: failures.map((f) => ({
        errorCode: f.error_code ?? 'UNKNOWN',
        count: f._count._all,
      })),
      storage: {
        importCount: storage._count._all,
        totalBytes: Number(storage._sum.size_bytes ?? 0),
        oldestReceivedAt: storage._min.received_at?.toISOString() ?? null,
        expiringWithin7Days: expiringSoon,
      },
      parsedReports: reports,
      topFailingDomains: topFailingDomains.map((d) => ({
        domainId: d.domain_id,
        failedImports: d._count._all,
      })),
    };
  }

  async listDmarcImports(query: AdminDmarcImportsQueryDto) {
    const where: Prisma.dmarc_report_importsWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.errorCode ? { error_code: query.errorCode } : {}),
      ...(query.from || query.to
        ? {
            received_at: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
      ...(query.search
        ? {
            OR: [
              {
                original_name: { contains: query.search, mode: 'insensitive' },
              },
              {
                domains: {
                  name: { contains: query.search, mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.dmarc_report_imports.count({ where }),
      this.prisma.dmarc_report_imports.findMany({
        where,
        orderBy: { received_at: 'desc' },
        ...paginate(query.page, query.limit),
        select: {
          id: true,
          source: true,
          original_name: true,
          size_bytes: true,
          status: true,
          error_code: true,
          error_detail: true,
          duplicate_of_id: true,
          received_at: true,
          processed_at: true,
          expires_at: true,
          domains: { select: { id: true, name: true } },
        },
      }),
    ]);
    return {
      page: query.page,
      limit: query.limit,
      total,
      items: rows.map((r) => ({
        id: r.id,
        source: r.source,
        fileName: r.original_name,
        sizeBytes: Number(r.size_bytes),
        status: r.status,
        errorCode: r.error_code,
        errorDetail: r.error_detail,
        duplicateOfId: r.duplicate_of_id,
        receivedAt: r.received_at.toISOString(),
        processedAt: r.processed_at?.toISOString() ?? null,
        expiresAt: r.expires_at.toISOString(),
        domain: r.domains,
        retryable: r.status === 'FAILED',
      })),
    };
  }

  async retryDmarcImport(
    importId: string,
    actorUserId: string,
    ctx?: AdminAuditContext,
  ) {
    if (!this.dmarc) {
      throw new ServiceUnavailableException('DMARC processing is unavailable.');
    }
    const result = await this.dmarc.retryFailedImport(importId);
    await this.prisma.audit_logs.create({
      data: withAuditContext(
        adminAuditData(
          {
            actorUserId,
            action: 'admin.dmarc_import_retried',
            entityType: 'dmarc_import',
            entityId: importId,
            after: { enqueued: result.enqueued },
          },
          ctx,
        ),
      ),
    });
    return result;
  }

  /**
   * Queues re-parsing of already-processed DMARC reports with the current
   * parser and sender-identification rules. Audited with the written reason.
   */
  async reprocessDmarcReports(
    input: { domainId?: string; reason: string },
    actorUserId: string,
    ctx?: AdminAuditContext,
  ) {
    if (!this.dmarc) {
      throw new ServiceUnavailableException('DMARC processing is unavailable.');
    }
    const result = await this.dmarc.requestReprocess(input.domainId);
    await this.prisma.audit_logs.create({
      data: withAuditContext(
        adminAuditData(
          {
            actorUserId,
            action: 'admin.dmarc_reprocess_requested',
            entityType: 'dmarc_import',
            entityId: input.domainId ?? 'all',
            after: { ...result, reason: input.reason },
          },
          ctx,
        ),
      ),
    });
    return result;
  }
}
