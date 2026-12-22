import {
  MonitoringOverdueLag,
  getMonitoringOverdueLag,
} from './monitoring-lag';
import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { grade, monitor_state, Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  MONITORING_DOMAIN_LOCK_TTL_MS,
  MONITORING_JOBS,
  MONITORING_QUEUE,
} from '../../../infrastructure/queue/queue.constants';
import { RunMonitoringDomainPayload } from '../../../infrastructure/queue/queue.types';
import { RedisService } from '../../../infrastructure/redis/redis.service';
import { sha256Hex } from '../../auth/domain/auth.types';
import { DomainVerificationService } from '../../domains/application/domain-verification.service';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { ScanOrchestratorService } from '../../scanner/application/scan-orchestrator.service';
import { CheckerResult } from '../../scanner/domain/scanner.types';
import {
  AvailabilityGapObservation,
  DetectedMonitoringChange,
  MonitoredObservationSnapshot,
  MonitoringChangeDetectorService,
} from './monitoring-change-detector.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { ProtectActivationRegistry } from '../../billing/application/protect-activation.registry';
import { withAuditContext } from '../../../common/audit/with-audit-context';
import { buildJobPayload } from '../../../infrastructure/queue/job-payload';
import {
  entitledSubscriptionWhere,
  resolveGraceDays,
} from './entitled-subscription-filter';
/** Shortest allowed cadence: each run performs many external DNS/TLS probes. */
/** Oldest due monitor later than one 15-minute tick plus slack triggers a warning. */
const OVERDUE_LAG_WARN_SECONDS = 30 * 60;

export const ALLOWED_INTERVAL_HOURS = [6, 12, 24, 72, 168] as const;
/** Minimum gap between two manual "Check now" runs of the same domain. */
const MIN_MANUAL_RUN_GAP_MS = 5 * 60 * 1000;
/** Hard bound on pages read for one batch (guards against pathological non-entitled piles). */
const MAX_DUE_PAGES_PER_BATCH = 20;
/** Protected domains per subscription (plan cap). */
const PROTECT_DOMAIN_CAP = 25;
/**
 * A due monitor rejected by the exact entitlement check is pushed this far
 * forward so it stops occupying the head of the due queue. If the customer
 * regains Protect it is picked up within this window (SUBSCRIPTION_INACTIVE
 * monitors are resumed immediately by resumeSubscriptionPausedMonitors).
 */
const NOT_ENTITLED_DEFER_HOURS = 6;

/**
 * Normalised, de-duplicated nameserver list from a persisted scan summary
 * (`scan_results.summary.domainBasics.nameservers`).
 */
export function extractNameservers(summary: unknown): string[] {
  const basics = (
    summary as { domainBasics?: { nameservers?: unknown } } | null
  )?.domainBasics;
  const raw: unknown[] = Array.isArray(basics?.nameservers)
    ? (basics.nameservers as unknown[])
    : [];
  return raw
    .filter((answer): answer is string => typeof answer === 'string')
    .map((answer) => answer.toLowerCase().replace(/\.$/, '').trim())
    .filter((answer) => answer.length > 0)
    .filter((answer, index, all) => all.indexOf(answer) === index)
    .sort((a, b) => a.localeCompare(b));
}

@Injectable()
export class MonitoringService implements OnModuleInit {
  private readonly logger = new Logger(MonitoringService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly domainVerification: DomainVerificationService,
    private readonly changeDetector: MonitoringChangeDetectorService,
    private readonly scanOrchestrator: ScanOrchestratorService,
    private readonly notificationsService: NotificationsService,
    @InjectQueue(MONITORING_QUEUE)
    private readonly monitoringQueue: Queue<RunMonitoringDomainPayload>,
    @Optional()
    private readonly configService?: ConfigService,
    @Optional()
    private readonly redisService?: RedisService,
    // Required for injection: a module that forgot WorkspacesModule must fail at
    // boot, not silently run without workspace/role checks.
    private readonly workspaceAccess?: WorkspaceAccessService,
    // Required for injection: recurring monitoring is a paid (Protect) capability.
    private readonly entitlements?: EntitlementsService,
    @Optional()
    private readonly protectActivation?: ProtectActivationRegistry,
  ) {}

  onModuleInit(): void {
    this.protectActivation?.register({
      enableProtection: (domainId, userId) =>
        this.enableMonitoring(domainId, userId),
    });
  }

  async enableMonitoring(
    domainId: string,
    userId: string,
    intervalHours?: number,
  ) {
    await this.domainVerification.assertDomainVerified(domainId, userId);
    const domainRow = await this.assertManagedDomain(domainId, userId, true);
    if (!domainRow) {
      throw new NotFoundException('Managed domain not found.');
    }

    // Protect gate: the domain's own workspace must hold a live subscription with a free slot.
    const subscriptionId = this.entitlements
      ? await this.entitlements.assertCanProtectDomain(
          domainRow.workspace_id,
          domainRow.id,
        )
      : null;

    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainRow.id },
    });

    // A previously disabled record keeps its saved interval unless the caller
    // explicitly picks a new one.
    const effectiveInterval =
      intervalHours ??
      existing?.interval_hours ??
      this.configService?.get<number>('MONITORING_INTERVAL_HOURS', 24) ??
      24;
    const now = new Date();
    const initialStatus = existing?.baseline_scan_id
      ? 'ACTIVE'
      : 'PENDING_INITIAL_SCAN';

    const record = existing
      ? await this.prisma.monitoring_domains.update({
          where: { id: existing.id },
          data: {
            active: true,
            ...(subscriptionId ? { subscription_id: subscriptionId } : {}),
            status: initialStatus,
            interval_hours: effectiveInterval,
            next_scan_at: this.planNextRun(existing, effectiveInterval, now),
            suspended_at: null,
            suspended_reason: null,
          },
        })
      : await this.prisma.monitoring_domains.create({
          data: {
            user_id: userId,
            subscription_id: subscriptionId,
            workspace_id: domainRow.workspace_id,
            domain_id: domainRow.id,
            name: domainRow.name,
            active: true,
            status: 'PENDING_INITIAL_SCAN',
            interval_hours: effectiveInterval,
            next_scan_at: now,
          },
        });

    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: userId,
        action: 'monitoring.enabled',
        entity_type: 'monitoring_domain',
        entity_id: record.id,
        after: {
          domain: domainRow.name,
          intervalHours: effectiveInterval,
          status: record.status,
        },
      }),
    });

    // Enqueue the initial baseline scan only when no baseline exists yet. A
    // re-enabled monitor with a baseline resumes its saved schedule; the
    // recurring tick picks it up when it is due.
    const alreadyActive =
      existing?.active &&
      (existing.status === 'ACTIVE' ||
        existing.status === 'PENDING_INITIAL_SCAN');
    const needsInitialScan = !existing?.baseline_scan_id;

    if (
      !alreadyActive &&
      needsInitialScan &&
      typeof this.monitoringQueue?.add === 'function'
    ) {
      const idempotencyKey = `monitor-init-${record.id}-${now.getTime()}`;
      try {
        await this.monitoringQueue.add(
          MONITORING_JOBS.RUN_DOMAIN_CHECK,
          buildJobPayload(
            {
              monitoringDomainId: record.id,
              domainId: record.domain_id,
              userId: record.user_id,
              domain: record.name,
              idempotencyKey,
            },
            { now },
          ),
          { jobId: idempotencyKey },
        );
      } catch (error) {
        this.logger.warn(
          `Failed to enqueue initial monitoring scan for ${record.name}: ${
            error instanceof Error ? error.message : 'unknown'
          }`,
        );
      }
    }

    return this.mapMonitoringRecord(record);
  }

  async pauseOrResumeMonitoring(
    domainId: string,
    userId: string,
    active: boolean,
  ) {
    const managed = await this.assertManagedDomain(domainId, userId, true);
    if (active) {
      await this.domainVerification.assertDomainVerified(domainId, userId);
    }
    // Resuming recurring monitoring needs the same Protect gate as enabling it.
    const resumeSubscriptionId =
      active && this.entitlements && managed
        ? await this.entitlements.assertCanProtectDomain(
            managed.workspace_id,
            domainId,
          )
        : null;

    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId },
    });
    if (!existing) {
      throw new NotFoundException(
        'Monitoring is not configured for this domain.',
      );
    }

    let nextStatus: 'ACTIVE' | 'PENDING_INITIAL_SCAN' | 'PAUSED' = 'PAUSED';
    if (active) {
      nextStatus = existing.baseline_scan_id
        ? 'ACTIVE'
        : 'PENDING_INITIAL_SCAN';
    }

    const updated = await this.prisma.monitoring_domains.update({
      where: { id: existing.id },
      data: {
        active,
        status: nextStatus,
        ...(resumeSubscriptionId
          ? { subscription_id: resumeSubscriptionId }
          : {}),
        ...(active
          ? {
              next_scan_at: this.planNextRun(
                existing,
                existing.interval_hours,
                new Date(),
              ),
              suspended_at: null,
              suspended_reason: null,
            }
          : {}),
      },
    });

    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: userId,
        action: active ? 'monitoring.resumed' : 'monitoring.paused',
        entity_type: 'monitoring_domain',
        entity_id: updated.id,
      }),
    });

    if (active) {
      await this.enqueueIfOverdue(updated, new Date());
    }

    return this.mapMonitoringRecord(updated);
  }

  async updateMonitoringSchedule(
    domainId: string,
    userId: string,
    intervalHours: number,
  ) {
    await this.domainVerification.assertDomainVerified(domainId, userId);
    const domain = await this.assertManagedDomain(domainId, userId, true);
    if (!domain) {
      throw new NotFoundException('Managed domain not found.');
    }
    // Changing a schedule is a Protect feature, same as enable/run-now.
    if (this.entitlements) {
      await this.entitlements.assertCanProtectDomain(
        domain.workspace_id,
        domain.id,
      );
    }

    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domain.id },
    });
    if (!existing) {
      throw new NotFoundException(
        'Monitoring is not configured for this domain.',
      );
    }
    if (existing.status === 'INACTIVE') {
      throw new NotFoundException(
        'Monitoring is disabled for this domain. Enable it first.',
      );
    }

    const updated = await this.prisma.monitoring_domains.update({
      where: { id: existing.id },
      data: {
        interval_hours: intervalHours,
        // Only an active monitor has a live schedule to move. A paused one
        // recomputes when it is resumed.
        ...(existing.active && intervalHours !== existing.interval_hours
          ? {
              next_scan_at: this.planNextRun(
                existing,
                intervalHours,
                new Date(),
              ),
            }
          : {}),
      },
    });

    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: userId,
        action: 'monitoring.schedule_updated',
        entity_type: 'monitoring_domain',
        entity_id: updated.id,
        before: { intervalHours: existing.interval_hours },
        after: { intervalHours, active: existing.active },
      }),
    });

    // planNextRun() sets next_scan_at = now for an overdue monitor; run it now
    // rather than leaving it for the next 15-minute tick.
    await this.enqueueIfOverdue(updated, new Date());

    return this.mapMonitoringRecord(updated);
  }

  /**
   * Starts a check right now without changing the configured schedule. The
   * result is stored like any scheduled run; the next scheduled time is then
   * counted from this run.
   */
  async runMonitoringNow(domainId: string, userId: string) {
    await this.domainVerification.assertDomainVerified(domainId, userId);
    const managedForRun = await this.assertManagedDomain(
      domainId,
      userId,
      true,
    );
    // A manual run of a protected monitor still needs a live Protect subscription.
    if (this.entitlements && managedForRun) {
      await this.entitlements.assertCanProtectDomain(
        managedForRun.workspace_id,
        domainId,
      );
    }
    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId },
    });
    if (!existing || existing.status === 'INACTIVE') {
      throw new NotFoundException(
        'Monitoring is not enabled for this domain. Enable it first.',
      );
    }
    if (!existing.active || existing.status === 'PAUSED') {
      throw new BadRequestException(
        'Resume monitoring before running a check.',
      );
    }

    const now = new Date();
    const cutoff = new Date(now.getTime() - MIN_MANUAL_RUN_GAP_MS);
    // Atomic claim: two concurrent clicks cannot both pass the throttle.
    const claimed = await this.prisma.monitoring_domains.updateMany({
      where: {
        id: existing.id,
        OR: [
          { last_manual_run_at: null },
          { last_manual_run_at: { lt: cutoff } },
        ],
      },
      data: { last_manual_run_at: now },
    });
    if (claimed.count === 0) {
      throw new HttpException(
        'A check was started recently. Please wait a few minutes before running another.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const idempotencyKey = `monitor-manual-${existing.id}-${now.getTime()}`;
    try {
      await this.monitoringQueue.add(
        MONITORING_JOBS.RUN_DOMAIN_CHECK,
        buildJobPayload(
          {
            monitoringDomainId: existing.id,
            domainId: existing.domain_id,
            userId: existing.user_id,
            domain: existing.name,
            idempotencyKey,
          },
          { now },
        ),
        { jobId: idempotencyKey },
      );
    } catch (error) {
      await this.prisma.monitoring_domains.update({
        where: { id: existing.id },
        data: { last_manual_run_at: existing.last_manual_run_at },
      });
      this.logger.warn(
        `Failed to enqueue manual monitoring run for domain=${existing.name}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      throw new ServiceUnavailableException(
        'Could not start the check right now. Please try again shortly.',
      );
    }

    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: userId,
        action: 'monitoring.run_now',
        entity_type: 'monitoring_domain',
        entity_id: existing.id,
      }),
    });

    return { queued: true as const, requestedAt: now.toISOString() };
  }

  async disableMonitoring(domainId: string, userId: string) {
    await this.assertManagedDomain(domainId, userId, true);
    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId },
    });
    if (!existing) {
      throw new NotFoundException(
        'Monitoring is not configured for this domain.',
      );
    }

    // Soft-disable: keep baseline, history, findings, score and the saved
    // schedule so enabling again resumes where monitoring left off.
    await this.prisma.monitoring_domains.update({
      where: { id: existing.id },
      data: { active: false, status: 'INACTIVE' },
    });

    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: userId,
        action: 'monitoring.disabled',
        entity_type: 'monitoring_domain',
        entity_id: existing.id,
      }),
    });

    return { disabled: true as const };
  }

  async getMonitoringStatus(userId: string, domainId: string) {
    await this.assertManagedDomain(domainId, userId, false);
    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId },
    });
    if (!existing) {
      return {
        domainId,
        enabled: false,
        active: false,
        status: 'INACTIVE',
      };
    }

    return {
      enabled: existing.status !== 'INACTIVE',
      ...this.mapMonitoringRecord(existing),
    };
  }

  /**
   * Workspace-wide monitoring overview for the dashboard: how many domains are being watched, when the
   * next scheduled check is due and which monitors need attention. Read-only; any workspace member
   * can see it (same visibility as the per-domain status). Only live (non-deleted) domains count.
   */
  async getWorkspaceMonitoringSummary(userId: string, workspaceId: string) {
    if (!this.workspaceAccess) {
      throw new ForbiddenException('Workspace access is unavailable.');
    }
    const membership = await this.workspaceAccess.assertMembership(
      userId,
      workspaceId,
    );
    this.workspaceAccess.assertCanView(membership);

    const rows = await this.prisma.monitoring_domains.findMany({
      where: {
        status: { not: 'INACTIVE' },
        domains_monitoring_domains_domain_idTodomains: {
          workspace_id: workspaceId,
          deleted_at: null,
        },
      },
      select: {
        domain_id: true,
        name: true,
        status: true,
        active: true,
        current_grade: true,
        last_scanned_at: true,
        next_scan_at: true,
      },
      orderBy: { name: 'asc' },
    });

    const running = rows.filter((r) => r.status === 'ACTIVE' && r.active);
    const needsAttention = rows.filter(
      (r) => r.status === 'SUSPENDED' || r.status === 'FAILED',
    );
    const nextDue = running
      .map((r) => r.next_scan_at)
      .filter((d): d is Date => d !== null)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    const lastChecked = rows
      .map((r) => r.last_scanned_at)
      .filter((d): d is Date => d !== null)
      .sort((a, b) => b.getTime() - a.getTime())[0];

    return {
      monitoredDomains: rows.length,
      activeDomains: running.length,
      pausedDomains: rows.filter((r) => r.status === 'PAUSED' || !r.active)
        .length,
      needsAttentionDomains: needsAttention.length,
      nextCheckAt: nextDue ? nextDue.toISOString() : null,
      lastCheckedAt: lastChecked ? lastChecked.toISOString() : null,
      domains: rows.slice(0, 10).map((r) => ({
        domainId: r.domain_id,
        name: r.name,
        status: r.status,
        grade: r.current_grade,
        lastCheckedAt: r.last_scanned_at?.toISOString() ?? null,
        nextCheckAt: r.next_scan_at?.toISOString() ?? null,
      })),
    };
  }

  async getMonitoringHistory(
    userId: string,
    domainId: string,
    pagination?: { page: number; limit: number },
  ) {
    await this.assertManagedDomain(domainId, userId, false);
    const page = pagination?.page ?? 1;
    const limit = pagination?.limit ?? 20;
    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId },
    });
    if (!existing) {
      return { items: [], total: 0, page, limit };
    }

    const where = { monitoring_domain_id: existing.id };
    const [rows, total] = await Promise.all([
      this.prisma.monitoring_history.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          scans: {
            select: {
              score_delivery: true,
              score_security: true,
              completed_at: true,
            },
          },
        },
      }),
      this.prisma.monitoring_history.count({ where }),
    ]);

    return {
      items: rows.map((h) => ({
        id: h.id,
        scanId: h.scan_id,
        score: h.score,
        grade: h.grade,
        state: h.state,
        changes: h.changes,
        deliveryScore: h.scans?.score_delivery ?? null,
        securityScore: h.scans?.score_security ?? null,
        createdAt: h.created_at.toISOString(),
      })),
      total,
      page,
      limit,
    };
  }

  async getMonitoringFindings(
    userId: string,
    domainId: string,
    pagination?: { page: number; limit: number },
  ) {
    await this.assertManagedDomain(domainId, userId, false);
    const page = pagination?.page ?? 1;
    const limit = pagination?.limit ?? 20;
    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId },
    });
    if (!existing) {
      return { items: [], total: 0, page, limit };
    }

    const where = { monitoring_domain_id: existing.id };
    const [rows, total] = await Promise.all([
      this.prisma.monitoring_findings.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.monitoring_findings.count({ where }),
    ]);

    return {
      items: rows.map((f) => ({
        id: f.id,
        monitoringDomainId: f.monitoring_domain_id,
        monitoringHistoryId: f.monitoring_history_id,
        scanId: f.scan_id,
        checkType: f.check_type,
        classification: f.classification,
        severity: f.severity,
        title: f.title,
        description: f.description,
        previousStatus: f.previous_status,
        newStatus: f.new_status,
        previousValue: f.previous_value,
        newValue: f.new_value,
        evidence: f.evidence,
        createdAt: f.created_at.toISOString(),
      })),
      total,
      page,
      limit,
    };
  }

  /**
   * Enqueues ONE batch of due scans. Kept for callers that want a single
   * bounded batch; the scheduler tick uses {@link drainDueMonitoringScans}.
   */
  async enqueueDueMonitoringScans(batchSize = 25): Promise<number> {
    const { queued } = await this.enqueueDueBatch(
      batchSize,
      new Date(),
      new Set(),
    );
    return queued;
  }

  /**
   * Overdue-lag health check, run after each scan tick. Logs an error when any entitled monitor
   * is more than two scan intervals late (the tick cannot keep up) and a warning when the oldest
   * due monitor is later than one tick plus slack. Never throws: monitoring must not fail because
   * the health query did.
   */
  async reportOverdueLag(): Promise<MonitoringOverdueLag | null> {
    try {
      const lag = await getMonitoringOverdueLag(
        this.prisma,
        resolveGraceDays(this.configService),
      );
      if (lag.badlyOverdueCount > 0) {
        this.logger.error(
          `Monitoring scheduler is falling behind: ${lag.badlyOverdueCount} monitor(s) more than 2x their interval overdue (due=${lag.dueCount}, maxLagSeconds=${Math.round(lag.maxLagSeconds)})`,
        );
      } else if (lag.maxLagSeconds > OVERDUE_LAG_WARN_SECONDS) {
        this.logger.warn(
          `Monitoring scan lag above threshold: oldest due monitor is ${Math.round(lag.maxLagSeconds)}s late (due=${lag.dueCount})`,
        );
      }
      return lag;
    } catch (error) {
      this.logger.warn(
        `Could not compute monitoring lag: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return null;
    }
  }

  /**
   * Scheduler tick body: keeps enqueueing batches until nothing is due or
   * `maxBatches` is reached (bound per tick so one tick cannot run forever; the
   * next tick continues). Monitors already enqueued in this tick are excluded
   * from later batches because their next_scan_at only moves when the run
   * finishes.
   */
  async drainDueMonitoringScans(
    batchSize = 25,
    maxBatches = 8,
  ): Promise<{ queued: number; batches: number; exhausted: boolean }> {
    const now = new Date();
    const handled = new Set<string>();
    let queued = 0;
    let batches = 0;
    let exhausted = false;
    while (batches < Math.max(1, maxBatches)) {
      const result = await this.enqueueDueBatch(batchSize, now, handled);
      batches += 1;
      queued += result.queued;
      if (result.exhausted) {
        exhausted = true;
        break;
      }
    }
    return { queued, batches, exhausted };
  }

  /**
   * One batch of due monitors.
   *
   * Starvation guard: the SQL pre-filter mirrors the grace/lapsed rules
   * (entitledSubscriptionWhere) so expired monitors are not even fetched. The
   * exact in-memory entitlement check still runs, and any monitor it rejects
   * is (a) excluded from further pages of this batch and (b) pushed forward by
   * NOT_ENTITLED_DEFER_HOURS so it leaves the head of the queue instead of
   * being re-read on every tick. We then keep paging until the batch is full
   * or the due set is exhausted, so a pile of non-entitled monitors can never
   * hide paying customers behind them.
   */
  private async enqueueDueBatch(
    batchSize: number,
    now: Date,
    handled: Set<string>,
  ): Promise<{ queued: number; exhausted: boolean }> {
    const pageSize = this.entitlements ? batchSize * 4 : batchSize;
    const graceDays = resolveGraceDays(this.configService);
    const selected: Array<{
      id: string;
      domain_id: string;
      user_id: string;
      name: string;
      next_scan_at: Date | null;
    }> = [];
    let exhausted = false;

    for (let page = 0; page < MAX_DUE_PAGES_PER_BATCH; page += 1) {
      const result = await this.fetchDueMonitorsPage({
        pageSize,
        now,
        graceDays,
        handled,
        selectedIds: selected.map((m) => m.id),
      });
      if (result.rawCount === 0) {
        exhausted = true;
        break;
      }
      selected.push(...result.entitled);
      if (selected.length >= batchSize) break;
      if (result.rawCount < pageSize) {
        exhausted = true;
        break;
      }
    }

    const batch = selected.slice(0, batchSize);
    for (const m of batch) handled.add(m.id);
    if (selected.length > batchSize) {
      // More entitled work is waiting for the next batch.
      exhausted = false;
    }

    const results = await Promise.all(
      batch.map((item) => this.enqueueDueMonitor(item, now)),
    );
    return { queued: results.filter(Boolean).length, exhausted };
  }

  private async deferNotEntitled(ids: string[], now: Date): Promise<void> {
    this.logger.log(
      `Scheduled monitoring deferred ${ids.length} monitor(s) without a live Protect entitlement by ${NOT_ENTITLED_DEFER_HOURS}h`,
    );
    try {
      await this.prisma.monitoring_domains.updateMany({
        where: { id: { in: ids }, active: true },
        data: {
          next_scan_at: new Date(
            now.getTime() + NOT_ENTITLED_DEFER_HOURS * 3_600_000,
          ),
        },
      });
    } catch (error) {
      // The `handled` set still keeps them out of this tick's later pages.
      this.logger.warn(
        `Could not defer non-entitled monitors: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  /**
   * PRODUCT DECISION - resubscribe resumes protection automatically.
   *
   * When a Protect subscription is cancelled/unpaid the DB trigger
   * deactivate_monitoring_on_status pauses its monitors with
   * suspended_reason = 'SUBSCRIPTION_INACTIVE' and keeps them linked to the OLD
   * subscription id. A customer who resubscribes gets a NEW subscription, so
   * without this step their monitors would stay PAUSED even though they are
   * paying again. We therefore re-attach those monitors (oldest suspension
   * first) to the workspace's current live subscription and resume them, up to
   * the free capacity of that subscription (min(quantity, 25) minus monitors
   * already active on it). Monitors the customer paused themselves, or that
   * were suspended for another reason (e.g. DOMAIN_DELETED), are never touched.
   * Anything beyond capacity stays paused; the owner picks which domains to
   * protect via the normal resume endpoint. The DB capacity trigger remains the
   * race-proof backstop: a row it rejects is skipped, not forced.
   *
   * Idempotent and safe to call repeatedly: it only acts on PAUSED rows with
   * that exact reason. Called by the recovery sweep and available to billing.
   */
  async resumeSubscriptionPausedMonitors(
    workspaceId: string,
    now: Date = new Date(),
  ): Promise<number> {
    if (!this.entitlements) return 0;
    const e = await this.entitlements.getWorkspaceEntitlements(
      workspaceId,
      now,
    );
    if (!e.scheduledMonitoring || !e.subscription) return 0;
    const subscriptionId = e.subscription.id;
    const capacityCap = Math.min(e.subscription.quantity, PROTECT_DOMAIN_CAP);
    const used = await this.prisma.monitoring_domains.count({
      where: { subscription_id: subscriptionId, active: true },
    });
    const free = capacityCap - used;
    if (free <= 0) return 0;

    const candidates = await this.prisma.monitoring_domains.findMany({
      where: {
        workspace_id: workspaceId,
        active: false,
        status: 'PAUSED',
        suspended_reason: 'SUBSCRIPTION_INACTIVE',
        domains_monitoring_domains_domain_idTodomains: {
          deleted_at: null,
          verified_at: { not: null },
        },
      },
      orderBy: { suspended_at: 'asc' },
      take: free,
    });

    const results = await Promise.all(
      candidates.map((monitor) =>
        this.resumeSingleMonitor(monitor, subscriptionId, now),
      ),
    );
    return results.filter(Boolean).length;
  }

  private async resumeSingleMonitor(
    monitor: {
      id: string;
      baseline_scan_id: string | null;
      interval_hours: number;
      next_scan_at: Date | null;
      last_scanned_at: Date | null;
    },
    subscriptionId: string,
    now: Date,
  ): Promise<boolean> {
    try {
      const updated = await this.prisma.monitoring_domains.update({
        where: { id: monitor.id },
        data: {
          active: true,
          subscription_id: subscriptionId,
          status: monitor.baseline_scan_id ? 'ACTIVE' : 'PENDING_INITIAL_SCAN',
          next_scan_at: this.planNextRun(monitor, monitor.interval_hours, now),
          suspended_at: null,
          suspended_reason: null,
        },
      });
      await this.prisma.audit_logs.create({
        data: withAuditContext({
          action: 'monitoring.resumed_after_resubscribe',
          entity_type: 'monitoring_domain',
          entity_id: updated.id,
          after: { subscriptionId },
        }),
      });
      await this.enqueueIfOverdue(updated, now);
      return true;
    } catch (error) {
      this.logger.warn(
        `Could not resume monitor=${monitor.id} after resubscribe: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return false;
    }
  }

  private async fetchDueMonitorsPage(input: {
    pageSize: number;
    now: Date;
    graceDays: number;
    handled: Set<string>;
    selectedIds: string[];
  }) {
    const { pageSize, now, graceDays, handled, selectedIds } = input;
    const excludeIds = [...handled, ...selectedIds];
    const due = await this.prisma.monitoring_domains.findMany({
      where: {
        active: true,
        status: { in: ['ACTIVE', 'PENDING_INITIAL_SCAN', 'FAILED'] },
        OR: [{ next_scan_at: null }, { next_scan_at: { lte: now } }],
        // Grace-aware pre-filter so unpaid/lapsed monitors never crowd out paid ones.
        subscriptions: entitledSubscriptionWhere(now, graceDays),
        domains_monitoring_domains_domain_idTodomains: {
          deleted_at: null,
          verified_at: { not: null },
          // Never scan a deleted client's domains (belt and braces: deleting
          // the workspace also soft-deletes them).
          workspaces: { deleted_at: null },
        },
        ...(excludeIds.length > 0 ? { id: { notIn: excludeIds } } : {}),
      },
      take: pageSize,
      orderBy: { next_scan_at: 'asc' },
    });
    if (due.length === 0) {
      return { rawCount: 0, entitled: [] as typeof due };
    }

    const entitled = this.entitlements
      ? await this.entitlements.filterEntitledMonitors(
          due,
          'scheduledMonitoring',
          now,
        )
      : due;
    const entitledIds = new Set(entitled.map((m) => m.id));
    const skippedHere: string[] = [];
    for (const m of due) {
      if (!entitledIds.has(m.id)) {
        skippedHere.push(m.id);
        handled.add(m.id);
      }
    }
    if (skippedHere.length > 0) {
      await this.deferNotEntitled(skippedHere, now);
    }
    return { rawCount: due.length, entitled };
  }

  /**
   * Recovery-job sweep: resumes subscription-paused monitors for every
   * workspace that has some and currently holds a live Protect entitlement.
   * Bounded per run; remaining workspaces are handled by the next run.
   */
  async resumeSubscriptionPausedMonitorsSweep(
    maxWorkspaces = 50,
    now: Date = new Date(),
  ): Promise<number> {
    if (!this.entitlements) return 0;
    const groups = await this.prisma.monitoring_domains.findMany({
      distinct: ['workspace_id'],
      select: { workspace_id: true },
      where: {
        active: false,
        status: 'PAUSED',
        suspended_reason: 'SUBSCRIPTION_INACTIVE',
        workspace_id: { not: null },
      },
      take: maxWorkspaces,
    });
    const workspaceIds = groups
      .map((g) => g.workspace_id)
      .filter((id): id is string => typeof id === 'string');
    if (workspaceIds.length === 0) return 0;
    const entitled = await this.entitlements.filterEntitledWorkspaceIds(
      workspaceIds,
      'scheduledMonitoring',
      now,
    );
    const counts = await Promise.all(
      workspaceIds
        .filter((workspaceId) => entitled.has(workspaceId))
        .map((workspaceId) =>
          this.resumeSubscriptionPausedMonitors(workspaceId, now),
        ),
    );
    const resumed = counts.reduce((sum, count) => sum + count, 0);
    if (resumed > 0) {
      this.logger.log(
        `Resumed ${resumed} subscription-paused monitor(s) after resubscribe`,
      );
    }
    return resumed;
  }

  /**
   * Enqueues one scheduled occurrence of a monitor. The job id is derived from
   * next_scan_at, so the tick and an immediate enqueue (schedule change,
   * resume, stale recovery) for the same occurrence never create duplicates.
   */
  private async enqueueDueMonitor(
    item: {
      id: string;
      domain_id: string;
      user_id: string;
      name: string;
      next_scan_at: Date | null;
    },
    now: Date,
  ): Promise<boolean> {
    const occurrence =
      item.next_scan_at?.getTime() ?? now.toISOString().slice(0, 13);
    const idempotencyKey = `monitor-${item.id}-${occurrence}`;
    try {
      // BullMQ silently ignores add() for a jobId that still exists, and
      // finished jobs are retained (failed: 7 days). Without this, a run
      // that exhausted its retries - or was skipped by the lock - would
      // block every later tick for the same occurrence.
      await this.clearFinishedJob(idempotencyKey);
      await this.monitoringQueue.add(
        MONITORING_JOBS.RUN_DOMAIN_CHECK,
        buildJobPayload(
          {
            monitoringDomainId: item.id,
            domainId: item.domain_id,
            userId: item.user_id,
            domain: item.name,
            idempotencyKey,
          },
          { now },
        ),
        { jobId: idempotencyKey },
      );
      return true;
    } catch (error) {
      this.logger.warn(
        `Failed to enqueue monitoring check for domain=${item.name}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return false;
    }
  }

  /** Best-effort: runs an overdue active monitor now instead of waiting for the 15-minute tick. */
  private async enqueueIfOverdue(
    monitor: {
      id: string;
      domain_id: string;
      user_id: string;
      name: string;
      active: boolean;
      status: string;
      next_scan_at: Date | null;
    },
    now: Date,
  ): Promise<void> {
    if (
      !monitor.active ||
      !['ACTIVE', 'PENDING_INITIAL_SCAN', 'FAILED'].includes(monitor.status) ||
      (monitor.next_scan_at && monitor.next_scan_at > now) ||
      typeof this.monitoringQueue?.add !== 'function'
    ) {
      return;
    }
    await this.enqueueDueMonitor(monitor, now);
  }

  private async checkMonitorRunEligibility(
    monitor: {
      active: boolean;
      status: string;
      workspace_id: string | null;
      subscription_id: string | null;
      domains_monitoring_domains_domain_idTodomains: {
        deleted_at: Date | null;
        verified_at: Date | null;
      } | null;
    } | null,
  ): Promise<string | null> {
    const domainRow = monitor?.domains_monitoring_domains_domain_idTodomains;
    if (
      !monitor?.active ||
      monitor.status === 'PAUSED' ||
      monitor.status === 'SUSPENDED' ||
      domainRow?.deleted_at !== null ||
      domainRow?.verified_at === null
    ) {
      return 'skipped_inactive_or_unverified';
    }
    // Recurring paid work: re-check the entitlement at run time so jobs queued before a
    // cancellation or payment failure cannot keep running.
    if (
      this.entitlements &&
      (
        await this.entitlements.filterEntitledMonitors(
          [monitor],
          'scheduledMonitoring',
        )
      ).length === 0
    ) {
      return 'skipped_not_entitled';
    }
    return null;
  }

  async executeMonitoringRun(
    monitoringDomainId: string,
  ): Promise<{ outcome: string }> {
    const lockToken = await this.acquireDomainLock(monitoringDomainId);
    if (lockToken === 'LOCKED') {
      return { outcome: 'skipped_concurrent_lock' };
    }

    try {
      const monitor = await this.prisma.monitoring_domains.findUnique({
        where: { id: monitoringDomainId },
        include: {
          domains_monitoring_domains_domain_idTodomains: true,
        },
      });

      const skipOutcome = await this.checkMonitorRunEligibility(monitor);
      if (skipOutcome || !monitor) {
        return { outcome: skipOutcome ?? 'skipped_inactive_or_unverified' };
      }

      const startedAt = new Date();
      const scan = await this.prisma.scans.create({
        data: {
          user_id: monitor.user_id,
          domain_id: monitor.domain_id,
          normalized_domain: monitor.name,
          source: 'MONITOR',
          status: 'RUNNING',
          started_at: startedAt,
        },
      });

      const scanOutcome = await this.scanOrchestrator.runScan({
        scanId: scan.id,
        domain: monitor.name,
        domainId: monitor.domain_id,
        expectedStartedAt: startedAt,
      });

      if (!scanOutcome.committed) {
        return { outcome: 'fenced_out' };
      }

      const persistedChecks = await this.prisma.scan_checks.findMany({
        where: { scan_id: scan.id },
      });

      const checkerResults =
        this.mapPersistedChecksToCheckerResults(persistedChecks);

      const now = new Date();
      const intervalHours = monitor.interval_hours || 24;
      const nextScanAt = new Date(now.getTime() + intervalHours * 3600 * 1000);
      const isScanFailed = scanOutcome.scores.scoreTotal === null;

      const previousSnapshot =
        (monitor.last_good_state as MonitoredObservationSnapshot | null) ??
        null;
      // The scanner persists the delegated nameservers in the scan summary
      // (scan_results.summary.domainBasics), not as dns_records rows.
      const scanResult = await this.prisma.scan_results.findUnique({
        where: { scan_id: scan.id },
        select: { summary: true },
      });
      const nameservers = extractNameservers(scanResult?.summary);

      // Never overwrite a valid baseline with an incomplete/failed scan
      const changes = isScanFailed
        ? []
        : this.changeDetector.detectChanges(checkerResults, previousSnapshot);
      const nextSnapshot = isScanFailed
        ? previousSnapshot
        : this.changeDetector.buildSnapshot(checkerResults, previousSnapshot);
      if (!isScanFailed && nameservers.length > 0) {
        if (!nextSnapshot) {
          throw new Error('Monitoring snapshot could not be initialized.');
        }
        nextSnapshot.NAMESERVERS = {
          status: 'PASS',
          normalizedValue: nameservers.join(', '),
        };
      }
      const availabilityGaps =
        this.changeDetector.detectAvailabilityGaps(checkerResults);

      const score = scanOutcome.scores.scoreTotal;
      const grade = scanOutcome.scores.grade ?? monitor.current_grade ?? 'F';
      const state = this.getMonitoringState(isScanFailed, score);

      let newlyObservedLookalikes: Array<{
        candidate: string;
        kind: string;
        registeredAt: string | null;
        registrar: string | null;
        hasMx: boolean;
        hasA: boolean;
      }> = [];

      // Alerts are persisted BEFORE the state commit. They are deduplicated by
      // key, so a retry after a crash regenerates the same alerts without
      // duplicating them, whereas creating them after the commit would lose
      // them: a retry compares against the already-updated baseline and sees
      // no change. Delivery runs after the commit and is also covered by the
      // notification recovery sweep.
      const detectionAlertIds = isScanFailed
        ? []
        : await this.collectPreCommitMonitoringAlerts({
            monitor,
            scanId: scan.id,
            changes,
            score,
            nameservers,
            previousNameservers:
              previousSnapshot?.NAMESERVERS?.normalizedValue ?? null,
            checkerResults,
          });

      await this.commitMonitoringRunState({
        monitor,
        scanId: scan.id,
        domainName: monitor.name,
        isScanFailed,
        score,
        grade: scanOutcome.scores.grade,
        historyGrade: grade,
        state,
        nextSnapshot,
        now,
        nextScanAt,
        changes,
        availabilityGaps,
        checkerResults,
        onNewLookalikes: (items) => {
          newlyObservedLookalikes = items;
        },
      });

      if (!isScanFailed) {
        await this.dispatchMonitoringRunAlerts({
          monitor,
          scanId: scan.id,
          detectionAlertIds,
          newlyObservedLookalikes,
        });
      }

      return {
        outcome: isScanFailed ? 'completed_with_scan_failure' : 'completed',
      };
    } finally {
      if (lockToken && lockToken !== 'LOCKED') {
        await this.releaseDomainLock(monitoringDomainId, lockToken);
      }
    }
  }

  private async commitMonitoringRunState(input: {
    monitor: {
      id: string;
      domain_id: string;
      baseline_scan_id: string | null;
      consecutive_failures: number;
      current_score: number | null;
      current_grade: grade | null;
    };
    scanId: string;
    isScanFailed: boolean;
    score: number | null;
    grade: grade | null;
    historyGrade: grade;
    state: monitor_state;
    nextSnapshot: MonitoredObservationSnapshot | null;
    now: Date;
    nextScanAt: Date;
    changes: DetectedMonitoringChange[];
    availabilityGaps: AvailabilityGapObservation[];
    checkerResults: CheckerResult[];
    onNewLookalikes: (
      items: Array<{
        candidate: string;
        kind: string;
        registeredAt: string | null;
        registrar: string | null;
        hasMx: boolean;
        hasA: boolean;
      }>,
    ) => void;
    domainName?: string;
  }) {
    const {
      monitor,
      scanId,
      isScanFailed,
      score,
      grade,
      historyGrade,
      state,
      nextSnapshot,
      now,
      nextScanAt,
      changes,
      availabilityGaps,
      checkerResults,
      onNewLookalikes,
    } = input;

    await this.prisma.$transaction(async (tx) => {
      const nextStatus = this.getNextMonitoringLifecycleStatus(
        isScanFailed,
        monitor.baseline_scan_id,
      );
      await tx.monitoring_domains.update({
        where: { id: monitor.id },
        data: {
          status: nextStatus,
          baseline_scan_id:
            !isScanFailed && !monitor.baseline_scan_id
              ? scanId
              : monitor.baseline_scan_id,
          consecutive_failures: isScanFailed
            ? monitor.consecutive_failures + 1
            : 0,
          previous_grade: monitor.current_grade,
          current_score: isScanFailed ? monitor.current_score : score,
          current_grade: isScanFailed ? monitor.current_grade : grade,
          last_state: state,
          last_good_state: nextSnapshot as Prisma.InputJsonValue,
          last_scanned_at: now,
          next_scan_at: nextScanAt,
        },
      });

      if (!isScanFailed && typeof tx.domains?.update === 'function') {
        await tx.domains.update({
          where: { id: monitor.domain_id },
          data: {
            current_score: score,
            current_grade: grade,
          },
        });
      }

      const history = await tx.monitoring_history.create({
        data: {
          monitoring_domain_id: monitor.id,
          scan_id: scanId,
          score,
          grade: historyGrade,
          state,
          changes: changes as unknown as Prisma.InputJsonValue,
        },
      });

      await this.persistMonitoringFindings(tx, {
        monitoringDomainId: monitor.id,
        monitoringHistoryId: history.id,
        scanId,
        domainName: input.domainName ?? '',
        changes,
        availabilityGaps,
      });

      if (!isScanFailed) {
        onNewLookalikes(
          await this.persistLookalikeObservations(
            tx,
            monitor.domain_id,
            checkerResults,
            now,
            !monitor.baseline_scan_id,
          ),
        );
      }
    });
  }

  private async dispatchMonitoringRunAlerts(input: {
    monitor: {
      id: string;
      domain_id: string;
      user_id: string;
      name: string;
      baseline_scan_id: string | null;
    };
    scanId: string;
    detectionAlertIds: string[];
    newlyObservedLookalikes: Array<{
      candidate: string;
      kind: string;
      registeredAt: string | null;
      registrar: string | null;
      hasMx: boolean;
      hasA: boolean;
    }>;
  }) {
    const { monitor, scanId, detectionAlertIds, newlyObservedLookalikes } =
      input;
    // The first successful scan is the baseline: every lookalike is "new" to
    // us then, so record them silently and only alert on later arrivals.
    const isBaselineRun = !monitor.baseline_scan_id;
    const lookalikeAlertIds =
      newlyObservedLookalikes.length > 0 && !isBaselineRun
        ? await this.createNewLookalikeAlerts(
            monitor.id,
            monitor.domain_id,
            monitor.user_id,
            monitor.name,
            scanId,
            newlyObservedLookalikes,
          )
        : [];
    await Promise.all(
      [...detectionAlertIds, ...lookalikeAlertIds].map((alertId) =>
        this.notificationsService.dispatchAlertNotifications(alertId),
      ),
    );
  }

  async recoverStaleMonitoringRuns(maxAgeMinutes = 30): Promise<number> {
    const cutoff = new Date(Date.now() - maxAgeMinutes * 60 * 1000);
    const where = {
      source: 'MONITOR' as const,
      status: 'RUNNING' as const,
      started_at: { lt: cutoff },
    };
    const stale = await this.prisma.scans.findMany({
      where,
      select: { id: true, domain_id: true },
    });
    if (stale.length === 0) {
      return 0;
    }
    const result = await this.prisma.scans.updateMany({
      where: { id: { in: stale.map((s) => s.id) }, status: 'RUNNING' },
      data: {
        status: 'FAILED',
        failure_reason: 'Recovered stale monitoring scan after worker timeout',
        completed_at: new Date(),
      },
    });

    // The crashed run may still hold the Redis domain lock, and the monitor's
    // next_scan_at is left in the past. Release the lock and re-enqueue so the
    // monitor does not wait for lock expiry plus the next tick.
    const domainIds = [
      ...new Set(
        stale.map((s) => s.domain_id).filter((id): id is string => !!id),
      ),
    ];
    if (domainIds.length > 0) {
      try {
        const monitors = await this.prisma.monitoring_domains.findMany({
          where: { domain_id: { in: domainIds }, active: true },
        });
        const now = new Date();
        await Promise.all(
          monitors.map(async (monitor) => {
            await this.forceReleaseDomainLock(monitor.id);
            await this.enqueueIfOverdue(monitor, now);
          }),
        );
      } catch (error) {
        this.logger.warn(
          `Stale-run follow-up failed: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
    }
    return result.count;
  }

  private async forceReleaseDomainLock(
    monitoringDomainId: string,
  ): Promise<void> {
    if (!this.redisService) {
      return;
    }
    try {
      await this.redisService
        .getClient()
        .del(`lock:monitoring:domain:${monitoringDomainId}`);
    } catch {
      // Best-effort: the lock TTL still bounds the delay.
    }
  }

  private async persistMonitoringFindings(
    tx: Prisma.TransactionClient,
    input: {
      monitoringDomainId: string;
      monitoringHistoryId: string;
      scanId: string;
      domainName: string;
      changes: DetectedMonitoringChange[];
      availabilityGaps: AvailabilityGapObservation[];
    },
  ): Promise<void> {
    if (!tx.monitoring_findings?.createMany) {
      return;
    }

    const rows: Prisma.monitoring_findingsCreateManyInput[] = [];

    for (const change of input.changes) {
      let severity: 'LOW' | 'MEDIUM' | 'HIGH' = 'LOW';
      if (change.kind === 'DEGRADED') {
        severity = change.newStatus === 'FAIL' ? 'HIGH' : 'MEDIUM';
      }

      rows.push({
        monitoring_domain_id: input.monitoringDomainId,
        monitoring_history_id: input.monitoringHistoryId,
        scan_id: input.scanId,
        check_type: change.checkType,
        classification: change.classification,
        severity,
        title: `${input.domainName}: ${change.checkType} ${change.classification.toLowerCase().replaceAll('_', ' ')}`,
        description: `${change.checkType} changed from ${change.previousStatus ?? 'UNKNOWN'} to ${change.newStatus}.`,
        previous_status: change.previousStatus,
        new_status: change.newStatus,
        previous_value: change.previousValue,
        new_value: change.newValue,
        evidence: change as unknown as Prisma.InputJsonValue,
      });
    }

    for (const gap of input.availabilityGaps) {
      rows.push({
        monitoring_domain_id: input.monitoringDomainId,
        monitoring_history_id: input.monitoringHistoryId,
        scan_id: input.scanId,
        check_type: gap.checkType,
        classification: gap.classification,
        severity: 'LOW',
        title: `${input.domainName}: ${gap.checkType} ${gap.classification === 'TEMPORARY_LOOKUP_FAILURE' ? 'temporary lookup failure' : 'assessment unavailable'}`,
        description:
          gap.reason ??
          `${gap.checkType} could not be assessed during this monitoring run; baseline preserved.`,
        new_status: gap.status,
        evidence: gap as unknown as Prisma.InputJsonValue,
      });
    }

    if (rows.length > 0) {
      await tx.monitoring_findings.createMany({ data: rows });
    }
  }

  private getMonitoringState(
    isScanFailed: boolean,
    score: number | null,
  ): 'HEALTHY' | 'DEGRADED' | 'FAILING' {
    if (isScanFailed || (score !== null && score < 70)) {
      return 'FAILING';
    }
    if (score !== null && score < 90) {
      return 'DEGRADED';
    }
    return 'HEALTHY';
  }

  private getNextMonitoringLifecycleStatus(
    isScanFailed: boolean,
    baselineScanId: string | null,
  ): 'ACTIVE' | 'FAILED' {
    if (!isScanFailed || baselineScanId) {
      return 'ACTIVE';
    }
    return 'FAILED';
  }

  private async createDeduplicatedAlerts(
    monitoringDomainId: string,
    domainId: string,
    userId: string,
    domainName: string,
    scanId: string,
    changes: DetectedMonitoringChange[],
  ): Promise<string[]> {
    const cooldownMinutes =
      this.configService?.get<number>('ALERT_COOLDOWN_MINUTES', 1440) ?? 1440;
    const now = new Date();
    const cooldownUntil = new Date(now.getTime() + cooldownMinutes * 60 * 1000);
    // Email-authentication / routing records must alert on any value change,
    // even when the check still passes (e.g. an SPF include was swapped).
    const RECORD_CHANGE_ALERT_CHECKS = new Set(['SPF', 'DKIM', 'DMARC', 'MX']);
    const alertableChanges = changes.filter(
      (change) =>
        change.kind === 'DEGRADED' ||
        change.kind === 'RECOVERED' ||
        (change.kind === 'MODIFIED' &&
          (RECORD_CHANGE_ALERT_CHECKS.has(change.checkType) ||
            // A different set of blocklist hits while still listed = new listing.
            (change.checkType === 'BLOCKLISTS' &&
              change.newStatus !== 'PASS'))),
    );
    const alertIds = await Promise.all(
      alertableChanges.map((change) =>
        this.createOrRefreshMonitoringAlert({
          monitoringDomainId,
          domainId,
          userId,
          domainName,
          scanId,
          change,
          now,
          cooldownUntil,
        }),
      ),
    );

    return alertIds.filter((id): id is string => id !== null);
  }

  private async createOrRefreshMonitoringAlert(input: {
    monitoringDomainId: string;
    domainId: string;
    userId: string;
    domainName: string;
    scanId: string;
    change: DetectedMonitoringChange;
    now: Date;
    cooldownUntil: Date;
  }): Promise<string | null> {
    const { change, now, cooldownUntil } = input;
    const alertType = this.getMonitoringAlertType(change);
    const severity = this.getMonitoringAlertSeverity(change);
    const dedupeKey = sha256Hex(
      `${input.monitoringDomainId}:${alertType}:${change.checkType}:${change.newStatus}:${change.newValue ?? 'null'}`,
    );

    const existing = await this.prisma.alerts.findUnique({
      where: { dedupe_key: dedupeKey },
    });
    if (
      existing &&
      (!existing.cooldown_until || existing.cooldown_until > now)
    ) {
      return null;
    }

    const isRecovered = change.kind === 'RECOVERED';
    const isRecordChange = change.kind === 'MODIFIED';
    let title = `${input.domainName}: ${change.checkType} changed to ${change.newStatus}`;
    let body = `${change.checkType} for ${input.domainName} changed from ${change.previousStatus} to ${change.newStatus}.`;
    if (isRecovered) {
      title = `${input.domainName}: ${change.checkType} recovered`;
      body = `${change.checkType} for ${input.domainName} improved from ${change.previousStatus} to ${change.newStatus}.`;
    } else if (isRecordChange) {
      title = `${input.domainName}: ${change.checkType} record changed`;
      body = `${change.checkType} for ${input.domainName} changed from "${change.previousValue ?? 'not set'}" to "${change.newValue ?? 'not set'}". The check status is still ${change.newStatus}.`;
    }
    const recommendedAction = isRecovered
      ? 'No action required. Continue monitoring.'
      : `Review the ${change.checkType} DNS record for ${input.domainName} and verify whether this change was authorized.`;

    if (existing) {
      await this.archiveAlertForReissue(existing.id, existing.dedupe_key);
    }
    let alert;
    try {
      alert = await this.prisma.alerts.create({
        data: {
          user_id: input.userId,
          domain_id: input.domainId,
          monitoring_domain_id: input.monitoringDomainId,
          category: 'MONITORING',
          type: alertType,
          severity,
          lifecycle_status: 'OPEN',
          title,
          body,
          recommended_action: recommendedAction,
          related_scan_id: input.scanId,
          cooldown_until: cooldownUntil,
          payload: change as unknown as Prisma.InputJsonValue,
          dedupe_key: dedupeKey,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return null;
      }
      throw error;
    }

    return alert.id;
  }

  /**
   * A repeated alert after its cooldown is issued as a NEW row so it is
   * notified again (notification_logs is unique per alert/user/channel). The
   * previous row keeps its history under a retired dedupe key.
   */
  private async archiveAlertForReissue(
    alertId: string,
    dedupeKey: string,
  ): Promise<void> {
    await this.prisma.alerts.update({
      where: { id: alertId },
      data: { dedupe_key: `${dedupeKey}#reissued-${Date.now()}` },
    });
  }

  private async createCustomMonitoringAlert(input: {
    monitoringDomainId: string;
    domainId: string;
    userId: string;
    domainName: string;
    scanId: string;
    dedupeKey: string;
    type:
      'SCORE_DROPPED' | 'RECOVERED' | 'DNS_RECORD_CHANGED' | 'DOMAIN_EXPIRING';
    severity: 'LOW' | 'MEDIUM' | 'HIGH';
    title: string;
    body: string;
    recommendedAction: string;
    payload: Record<string, unknown>;
    /** One-shot alerts (e.g. expiry thresholds) are never re-issued once raised. */
    oneShot?: boolean;
  }): Promise<string | null> {
    const cooldownMinutes =
      this.configService?.get<number>('ALERT_COOLDOWN_MINUTES', 1440) ?? 1440;
    const now = new Date();
    const cooldownUntil = new Date(now.getTime() + cooldownMinutes * 60 * 1000);
    const dedupeKey = sha256Hex(
      `${input.monitoringDomainId}:${input.dedupeKey}`,
    );
    const existing = await this.prisma.alerts.findUnique({
      where: { dedupe_key: dedupeKey },
    });
    if (
      existing &&
      (input.oneShot ||
        !existing.cooldown_until ||
        existing.cooldown_until > now)
    ) {
      return null;
    }

    if (existing) {
      await this.archiveAlertForReissue(existing.id, existing.dedupe_key);
    }
    let alert;
    try {
      alert = await this.prisma.alerts.create({
        data: {
          user_id: input.userId,
          domain_id: input.domainId,
          monitoring_domain_id: input.monitoringDomainId,
          category: 'MONITORING',
          type: input.type,
          severity: input.severity,
          lifecycle_status: 'OPEN',
          title: input.title,
          body: input.body,
          recommended_action: input.recommendedAction,
          related_scan_id: input.scanId,
          cooldown_until: cooldownUntil,
          payload: input.payload as Prisma.InputJsonValue,
          dedupe_key: dedupeKey,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return null;
      }
      throw error;
    }
    return alert.id;
  }

  private async createScoreChangeAlerts(
    monitoringDomainId: string,
    domainId: string,
    userId: string,
    domainName: string,
    scanId: string,
    previousScore: number,
    newScore: number,
  ): Promise<string[]> {
    const delta = newScore - previousScore;
    if (Math.abs(delta) < 5) {
      return [];
    }
    const improved = delta >= 5;
    const dropSeverity = newScore < 70 ? 'HIGH' : 'MEDIUM';
    const alertId = await this.createCustomMonitoringAlert({
      monitoringDomainId,
      domainId,
      userId,
      domainName,
      scanId,
      dedupeKey: `score:${improved ? 'improved' : 'dropped'}:${previousScore}:${newScore}`,
      type: improved ? 'RECOVERED' : 'SCORE_DROPPED',
      severity: improved ? 'LOW' : dropSeverity,
      title: improved
        ? `${domainName}: overall score improved`
        : `${domainName}: overall score dropped`,
      body: `${domainName} overall score changed from ${previousScore} to ${newScore} (${delta > 0 ? '+' : ''}${delta} points).`,
      recommendedAction: improved
        ? 'No action required. Continue monitoring.'
        : 'Review urgent findings and remediate the checks that caused the score drop.',
      payload: {
        previousScore,
        newScore,
        delta,
        change: improved ? 'IMPROVED' : 'DROPPED',
      },
    });
    return alertId ? [alertId] : [];
  }

  private async createNameserverChangeAlert(
    monitoringDomainId: string,
    domainId: string,
    userId: string,
    domainName: string,
    scanId: string,
    previousNameservers: string | null,
    newNameservers: string,
  ): Promise<string[]> {
    if (!previousNameservers || previousNameservers === newNameservers) {
      return [];
    }
    const alertId = await this.createCustomMonitoringAlert({
      monitoringDomainId,
      domainId,
      userId,
      domainName,
      scanId,
      dedupeKey: `nameservers:${previousNameservers}:${newNameservers}`,
      type: 'DNS_RECORD_CHANGED',
      severity: 'MEDIUM',
      title: `${domainName}: nameserver records changed`,
      body: `Nameservers for ${domainName} changed from ${previousNameservers} to ${newNameservers}.`,
      recommendedAction:
        'Verify that the nameserver change was authorized with your DNS provider or registrar.',
      payload: {
        checkType: 'NAMESERVERS',
        previousValue: previousNameservers,
        newValue: newNameservers,
      },
    });
    return alertId ? [alertId] : [];
  }

  private mapPersistedChecksToCheckerResults(
    persistedChecks: Array<{
      check_type: string;
      category: string;
      status: string;
      details: unknown;
    }>,
  ): CheckerResult[] {
    return persistedChecks.map((c) => {
      const details = (c.details ?? {}) as Record<string, unknown>;
      return {
        checkType: c.check_type,
        category: c.category,
        logicalStatus: (details.logicalStatus ?? c.status) as
          'PASS' | 'WARNING' | 'FAIL' | 'NOT_ASSESSED' | 'ERROR' | 'INFO',
        observedValue:
          typeof details.observedValue === 'string'
            ? details.observedValue
            : null,
        errorReason:
          typeof details.errorReason === 'string' ? details.errorReason : null,
        // Expiry alerts read expiresAt/daysRemaining from the evidence the
        // scanner persisted; dropping it silently disabled those alerts.
        evidence:
          details.evidence && typeof details.evidence === 'object'
            ? (details.evidence as Record<string, unknown>)
            : {},
      };
    }) as unknown as CheckerResult[];
  }

  private async collectPreCommitMonitoringAlerts(input: {
    monitor: {
      id: string;
      domain_id: string;
      user_id: string;
      name: string;
      current_score: number | null;
    };
    scanId: string;
    changes: DetectedMonitoringChange[];
    score: number | null;
    nameservers: string[];
    previousNameservers: string | null;
    checkerResults: CheckerResult[];
  }): Promise<string[]> {
    const {
      monitor,
      scanId,
      changes,
      score,
      nameservers,
      previousNameservers,
      checkerResults,
    } = input;
    const alertIds: string[] = [];
    if (changes.length > 0) {
      alertIds.push(
        ...(await this.createDeduplicatedAlerts(
          monitor.id,
          monitor.domain_id,
          monitor.user_id,
          monitor.name,
          scanId,
          changes,
        )),
      );
    }
    if (typeof score === 'number' && monitor.current_score !== null) {
      alertIds.push(
        ...(await this.createScoreChangeAlerts(
          monitor.id,
          monitor.domain_id,
          monitor.user_id,
          monitor.name,
          scanId,
          monitor.current_score,
          score,
        )),
      );
    }
    if (nameservers.length > 0) {
      alertIds.push(
        ...(await this.createNameserverChangeAlert(
          monitor.id,
          monitor.domain_id,
          monitor.user_id,
          monitor.name,
          scanId,
          previousNameservers,
          nameservers.join(', '),
        )),
      );
    }
    alertIds.push(
      ...(await this.createExpiryThresholdAlerts(
        monitor.id,
        monitor.domain_id,
        monitor.user_id,
        monitor.name,
        scanId,
        checkerResults,
      )),
    );
    return alertIds;
  }

  private buildExpiryThresholdAlertInput(
    monitoringDomainId: string,
    domainId: string,
    userId: string,
    domainName: string,
    scanId: string,
    checkerResults: CheckerResult[],
    checkType: 'DOMAIN_EXPIRY' | 'TLS_CERTIFICATE',
  ) {
    const expiryResult = checkerResults.find(
      (result) => result.checkType === checkType,
    );
    if (
      !expiryResult ||
      expiryResult.logicalStatus === 'NOT_ASSESSED' ||
      expiryResult.logicalStatus === 'ERROR'
    ) {
      return null;
    }
    const evidence =
      expiryResult.evidence && typeof expiryResult.evidence === 'object'
        ? expiryResult.evidence
        : null;
    const expiresAt =
      typeof evidence?.expiresAt === 'string' ? evidence.expiresAt : null;
    const daysRemaining =
      typeof evidence?.daysRemaining === 'number'
        ? evidence.daysRemaining
        : null;
    if (!expiresAt || daysRemaining === null) {
      return null;
    }

    // Alert only for the tightest threshold already crossed (e.g. 5 days
    // remaining -> the 7-day alert), so crossing one boundary raises one alert.
    const threshold = [1, 7, 14, 30].find((t) => daysRemaining <= t);
    if (threshold === undefined) {
      return null;
    }

    const isTls = checkType === 'TLS_CERTIFICATE';
    const subjectFull = isTls ? 'TLS certificate' : 'domain registration';
    const subjectShort = isTls ? 'TLS certificate' : 'domain';
    const dayUnit = threshold === 1 ? 'day' : 'days';
    const title =
      daysRemaining <= 0
        ? `${domainName}: ${subjectFull} has expired`
        : `${domainName}: ${subjectShort} expires in ${threshold} ${dayUnit} or less`;

    return {
      monitoringDomainId,
      domainId,
      userId,
      domainName,
      scanId,
      dedupeKey: `${checkType.toLowerCase()}:${expiresAt}:${threshold}`,
      type: 'DOMAIN_EXPIRING' as const,
      severity: threshold <= 7 ? ('HIGH' as const) : ('MEDIUM' as const),
      title,
      body: `${domainName} ${subjectFull} expires ${expiresAt}; ${daysRemaining} day(s) remain.`,
      recommendedAction: isTls
        ? 'Renew or replace the HTTPS certificate and deploy it to the serving host.'
        : 'Enable or verify domain auto-renewal with the registrar.',
      payload: { checkType, expiresAt, daysRemaining, threshold },
      oneShot: true,
    };
  }

  private async createExpiryThresholdAlerts(
    monitoringDomainId: string,
    domainId: string,
    userId: string,
    domainName: string,
    scanId: string,
    checkerResults: CheckerResult[],
  ): Promise<string[]> {
    const inputs = (['DOMAIN_EXPIRY', 'TLS_CERTIFICATE'] as const)
      .map((checkType) =>
        this.buildExpiryThresholdAlertInput(
          monitoringDomainId,
          domainId,
          userId,
          domainName,
          scanId,
          checkerResults,
          checkType,
        ),
      )
      .filter((item): item is NonNullable<typeof item> => item !== null);

    const created = await Promise.all(
      inputs.map((item) => this.createCustomMonitoringAlert(item)),
    );
    return created.filter((id): id is string => Boolean(id));
  }

  private getMonitoringAlertType(change: DetectedMonitoringChange) {
    if (change.kind === 'RECOVERED') {
      return 'RECOVERED';
    }
    switch (change.checkType) {
      case 'DMARC':
        return 'DMARC_POLICY_CHANGED';
      case 'BLOCKLISTS':
        return 'BLOCKLISTED';
      case 'DOMAIN_EXPIRY':
        return 'DOMAIN_EXPIRING';
      case 'TLS_CERTIFICATE':
        return 'DOMAIN_EXPIRING';
      case 'FORGOTTEN_SERVICES':
        return 'FORGOTTEN_SERVICE';
      default:
        return 'DNS_RECORD_CHANGED';
    }
  }

  private getMonitoringAlertSeverity(change: DetectedMonitoringChange) {
    if (change.kind === 'RECOVERED') {
      return 'LOW';
    }
    return change.newStatus === 'FAIL' ? 'HIGH' : 'MEDIUM';
  }

  async getDomainLookalikes(
    userId: string,
    domainId: string,
    pagination?: { page: number; limit: number },
  ) {
    await this.assertManagedDomain(domainId, userId, false);
    const page = pagination?.page ?? 1;
    const limit = pagination?.limit ?? 20;
    const domainRow = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        deleted_at: null,
      },
      select: { id: true, name: true },
    });
    if (!domainRow) {
      throw new NotFoundException('Managed domain not found.');
    }

    const where = { domain_id: domainRow.id };
    const [rows, total] = await Promise.all([
      this.prisma.lookalike_domains.findMany({
        where,
        orderBy: [{ first_seen_at: 'desc' }, { candidate_domain: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.lookalike_domains.count({ where }),
    ]);

    return {
      items: rows.map((row) => ({
        id: row.id,
        candidateDomain: row.candidate_domain,
        kind: row.kind,
        registeredAt: row.registered_at?.toISOString() ?? null,
        registrar: row.registrar ?? null,
        hasMx: row.has_mx ?? false,
        hasWeb: row.has_web ?? false,
        status: row.status,
        firstSeenAt: row.first_seen_at.toISOString(),
        lastSeenAt: row.last_seen_at.toISOString(),
      })),
      total,
      page,
      limit,
    };
  }

  async updateLookalikeStatus(
    domainId: string,
    lookalikeId: string,
    userId: string,
    status:
      'NEW' | 'REVIEWED' | 'DISMISSED' | 'REPORTED' | 'TAKEN_DOWN' | 'OWNED',
  ) {
    const managed = await this.assertManagedDomain(domainId, userId, true);
    const domainRow = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        deleted_at: null,
      },
      select: { id: true },
    });
    if (!domainRow || !managed) {
      throw new NotFoundException('Managed domain not found.');
    }
    // Lookalike triage is part of Protect.
    if (this.entitlements) {
      await this.entitlements.assertCanProtectDomain(
        managed.workspace_id,
        domainRow.id,
      );
    }

    const existing = await this.prisma.lookalike_domains.findFirst({
      where: { id: lookalikeId, domain_id: domainRow.id },
    });
    if (!existing) {
      throw new NotFoundException('Lookalike domain record not found.');
    }

    const updated = await this.prisma.lookalike_domains.update({
      where: { id: existing.id },
      data: { status },
    });

    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: userId,
        action: 'monitoring.lookalike_status_updated',
        entity_type: 'lookalike_domain',
        entity_id: updated.id,
        before: { status: existing.status },
        after: { status: updated.status },
      }),
    });

    return {
      id: updated.id,
      candidateDomain: updated.candidate_domain,
      status: updated.status,
    };
  }

  private async persistLookalikeObservations(
    tx: Prisma.TransactionClient,
    domainId: string,
    checkerResults: CheckerResult[],
    now: Date,
    isBaselineRun = false,
  ): Promise<
    Array<{
      candidate: string;
      kind: string;
      registeredAt: string | null;
      registrar: string | null;
      hasMx: boolean;
      hasA: boolean;
    }>
  > {
    if (!tx.lookalike_domains) {
      return [];
    }

    const lookalikeCheck = checkerResults.find(
      (c) => c.checkType === 'LOOKALIKE_DOMAINS',
    );
    const rawSignals = lookalikeCheck?.evidence?.activeSignals;
    if (!Array.isArray(rawSignals) || rawSignals.length === 0) {
      return [];
    }

    const validKinds = new Set([
      'TYPO',
      'HOMOGLYPH',
      'HYPHEN',
      'TLD_SWAP',
      'KEYWORD',
      'OTHER',
    ]);
    const signals = rawSignals
      .filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === 'object',
      )
      .map((s) => ({
        candidate:
          typeof s.candidate === 'string'
            ? s.candidate.trim().toLowerCase()
            : '',
        kind:
          typeof s.kind === 'string' && validKinds.has(s.kind.toUpperCase())
            ? (s.kind.toUpperCase() as
                | 'TYPO'
                | 'HOMOGLYPH'
                | 'HYPHEN'
                | 'TLD_SWAP'
                | 'KEYWORD'
                | 'OTHER')
            : ('OTHER' as const),
        registeredAt:
          typeof s.registeredAt === 'string' ? s.registeredAt : null,
        registrar: typeof s.registrar === 'string' ? s.registrar : null,
        hasMx: s.hasMx === true,
        hasA: s.hasA === true,
      }))
      .filter((s) => s.candidate.length > 0);

    if (signals.length === 0) {
      return [];
    }

    const existingRows = await tx.lookalike_domains.findMany({
      where: {
        domain_id: domainId,
        candidate_domain: { in: signals.map((s) => s.candidate) },
      },
    });
    const existingByDomain = new Map(
      existingRows.map((row) => [row.candidate_domain.toLowerCase(), row]),
    );

    const newlyObserved: Array<{
      candidate: string;
      kind: string;
      registeredAt: string | null;
      registrar: string | null;
      hasMx: boolean;
      hasA: boolean;
    }> = [];

    const operations: Array<Promise<unknown>> = [];
    for (const sig of signals) {
      const parsedRegDate =
        sig.registeredAt && !Number.isNaN(Date.parse(sig.registeredAt))
          ? new Date(sig.registeredAt)
          : null;
      const existing = existingByDomain.get(sig.candidate);
      if (existing) {
        operations.push(
          tx.lookalike_domains.update({
            where: { id: existing.id },
            data: {
              last_seen_at: now,
              has_mx: sig.hasMx,
              has_web: sig.hasA,
              registered_at: existing.registered_at ?? parsedRegDate,
              registrar: existing.registrar ?? sig.registrar,
            },
          }),
        );
      } else {
        newlyObserved.push(sig);
        operations.push(
          tx.lookalike_domains.create({
            data: {
              domain_id: domainId,
              candidate_domain: sig.candidate,
              kind: sig.kind,
              registered_at: parsedRegDate,
              registrar: sig.registrar,
              has_mx: sig.hasMx,
              has_web: sig.hasA,
              status: 'NEW',
              first_seen_at: now,
              last_seen_at: now,
              // Baseline observations are recorded silently; stamp alert_sent_at
              // so the weekly LookalikeMonitorService sweep does not re-alert on them.
              ...(isBaselineRun ? { alert_sent_at: now } : {}),
            },
          }),
        );
      }
    }

    await Promise.all(operations);
    return newlyObserved;
  }

  private async createNewLookalikeAlerts(
    monitoringDomainId: string,
    domainId: string,
    userId: string,
    domainName: string,
    scanId: string,
    newlyObserved: Array<{
      candidate: string;
      kind: string;
      registeredAt: string | null;
      registrar: string | null;
      hasMx: boolean;
      hasA: boolean;
    }>,
  ): Promise<string[]> {
    if (newlyObserved.length === 0) {
      return [];
    }
    const cooldownMinutes =
      this.configService?.get<number>('ALERT_COOLDOWN_MINUTES', 1440) ?? 1440;
    const cooldownUntil = new Date(Date.now() + cooldownMinutes * 60 * 1000);

    // ONE digest alert per scan. A domain with dozens of lookalike candidates
    // must not produce dozens of emails from a single run.
    const sorted = [...newlyObserved].sort(
      (a, b) => Number(b.hasMx) - Number(a.hasMx),
    );
    const anyMx = sorted.some((sig) => sig.hasMx);
    const single = sorted.length === 1 ? sorted[0] : null;
    const describe = (sig: (typeof sorted)[number]) =>
      `${sig.candidate} (${sig.kind}${sig.hasMx ? ', MX active' : ''}${
        sig.registeredAt
          ? `, registered ${new Date(sig.registeredAt).toISOString().slice(0, 10)}`
          : ''
      })`;
    const listed = sorted.slice(0, 10).map(describe);
    const more =
      sorted.length > listed.length
        ? ` and ${sorted.length - listed.length} more`
        : '';
    const dedupeKey = sha256Hex(
      `${monitoringDomainId}:LOOKALIKE_DOMAIN:${scanId}`,
    );
    try {
      const alert = await this.prisma.alerts.create({
        data: {
          user_id: userId,
          domain_id: domainId,
          monitoring_domain_id: monitoringDomainId,
          category: 'MONITORING',
          type: 'LOOKALIKE_DOMAIN',
          severity: anyMx ? 'HIGH' : 'MEDIUM',
          lifecycle_status: 'OPEN',
          title: single
            ? `${domainName}: New lookalike domain detected (${single.candidate})`
            : `${domainName}: ${sorted.length} new lookalike domains detected`,
          body: `Newly observed active lookalike domain${sorted.length === 1 ? '' : 's'}: ${listed.join('; ')}${more}.`,
          recommended_action:
            'Verify whether you own these domains. If unauthorized, monitor for impersonation or initiate registrar takedown.',
          related_scan_id: scanId,
          cooldown_until: cooldownUntil,
          payload: {
            count: sorted.length,
            candidates: sorted.slice(0, 50),
          },
          dedupe_key: dedupeKey,
        },
      });
      // Mark these rows as alerted so the weekly LookalikeMonitorService sweep
      // does not emit a duplicate digest alert for the same observations.
      if (typeof this.prisma.lookalike_domains?.updateMany === 'function') {
        await this.prisma.lookalike_domains.updateMany({
          where: {
            domain_id: domainId,
            candidate_domain: { in: sorted.map((sig) => sig.candidate) },
            alert_sent_at: null,
          },
          data: { alert_sent_at: new Date() },
        });
      }
      return [alert.id];
    } catch (error) {
      if (isUniqueViolation(error)) {
        return [];
      }
      throw error;
    }
  }

  private async acquireDomainLock(
    monitoringDomainId: string,
  ): Promise<string | null> {
    if (!this.redisService) {
      return null;
    }
    const client = this.redisService.getClient();
    const token = randomUUID();
    let result: string | null;
    try {
      result = await client.set(
        `lock:monitoring:domain:${monitoringDomainId}`,
        token,
        'PX',
        MONITORING_DOMAIN_LOCK_TTL_MS,
        'NX',
      );
    } catch (error) {
      // Fail closed: running unlocked could execute the same domain twice in
      // parallel. Throwing lets BullMQ retry with backoff once Redis is back.
      throw new ServiceUnavailableException(
        `Monitoring lock unavailable: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
    return result === 'OK' ? token : 'LOCKED';
  }

  private async clearFinishedJob(jobId: string): Promise<void> {
    if (typeof this.monitoringQueue?.getJob !== 'function') {
      return;
    }
    const existing = await this.monitoringQueue.getJob(jobId);
    if (!existing) {
      return;
    }
    const state = await existing.getState();
    if (state === 'completed' || state === 'failed') {
      await existing.remove();
    }
  }

  /**
   * Called by the worker when a monitoring run exhausted its retries (or hit
   * a permanent error). Records the failure on the monitor and moves
   * next_scan_at forward so the monitor is retried at its normal cadence
   * instead of staying frozen on a stale occurrence.
   */
  async recordRunFailure(
    monitoringDomainId: string,
    reason: string,
  ): Promise<void> {
    const monitor = await this.prisma.monitoring_domains.findUnique({
      where: { id: monitoringDomainId },
      select: {
        id: true,
        domain_id: true,
        active: true,
        status: true,
        interval_hours: true,
        consecutive_failures: true,
      },
    });
    if (
      !monitor?.active ||
      monitor.status === 'PAUSED' ||
      monitor.status === 'SUSPENDED'
    ) {
      return;
    }
    const now = new Date();
    const intervalHours = monitor.interval_hours || 24;
    await this.prisma.$transaction([
      this.prisma.monitoring_domains.update({
        where: { id: monitor.id },
        data: {
          status: 'FAILED',
          consecutive_failures: monitor.consecutive_failures + 1,
          last_state: 'UNKNOWN',
          next_scan_at: new Date(now.getTime() + intervalHours * 3600 * 1000),
        },
      }),
      this.prisma.scans.updateMany({
        where: {
          domain_id: monitor.domain_id,
          source: 'MONITOR',
          status: 'RUNNING',
        },
        data: {
          status: 'FAILED',
          failure_reason: `Monitoring run failed: ${reason}`.slice(0, 500),
          completed_at: now,
        },
      }),
    ]);
    this.logger.warn(
      `Monitoring run failed permanently monitor=${monitor.id} consecutiveFailures=${monitor.consecutive_failures + 1}`,
    );
  }

  private async assertManagedDomain(
    domainId: string,
    userId: string,
    requireWrite: boolean,
  ) {
    if (typeof this.prisma.domains?.findFirst !== 'function') {
      return null;
    }
    if (this.workspaceAccess) {
      const workspaceId = await this.workspaceAccess.getWorkspaceIdForDomain(
        userId,
        domainId,
      );
      if (!workspaceId) {
        throw new NotFoundException('Managed domain not found.');
      }
      const membership = await this.workspaceAccess.assertMembership(
        userId,
        workspaceId,
      );
      if (requireWrite) {
        this.workspaceAccess.assertCanOperate(membership);
      }
      const domain = await this.prisma.domains.findFirst({
        where: {
          id: domainId,
          workspace_id: workspaceId,
          deleted_at: null,
        },
      });
      if (!domain) {
        throw new NotFoundException('Managed domain not found.');
      }
      return domain;
    }

    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, user_id: userId, deleted_at: null },
    });
    if (!domain) {
      throw new NotFoundException('Managed domain not found.');
    }
    return domain;
  }

  private async releaseDomainLock(
    monitoringDomainId: string,
    token: string,
  ): Promise<void> {
    if (!this.redisService) {
      return;
    }
    try {
      const client = this.redisService.getClient();
      const key = `lock:monitoring:domain:${monitoringDomainId}`;
      const current = await client.get(key);
      if (current === token) {
        await client.del(key);
      }
    } catch {
      // Best-effort lock release
    }
  }

  /**
   * Next run for a monitor that is (re)activated or whose interval changes.
   * - Interval unchanged: keep the saved time when still in the future,
   *   otherwise it is overdue and runs now (once, not once per missed slot).
   * - Interval changed: count from the last completed scan (overdue -> now).
   */
  private planNextRun(
    existing: {
      next_scan_at: Date | null;
      last_scanned_at: Date | null;
      interval_hours: number;
    },
    intervalHours: number,
    now: Date,
  ): Date {
    if (intervalHours !== existing.interval_hours && existing.last_scanned_at) {
      const candidate = new Date(
        existing.last_scanned_at.getTime() + intervalHours * 3600 * 1000,
      );
      return candidate > now ? candidate : now;
    }
    return existing.next_scan_at && existing.next_scan_at > now
      ? existing.next_scan_at
      : now;
  }

  private mapMonitoringRecord(row: {
    id: string;
    domain_id: string;
    name: string;
    active: boolean;
    status?: string;
    interval_hours?: number;
    baseline_scan_id?: string | null;
    consecutive_failures?: number;
    current_score: number | null;
    current_grade: string | null;
    last_state: string;
    last_scanned_at: Date | null;
    next_scan_at: Date | null;
  }) {
    return {
      monitoringDomainId: row.id,
      domainId: row.domain_id,
      domain: row.name,
      active: row.active,
      status: row.status ?? (row.active ? 'ACTIVE' : 'PAUSED'),
      intervalHours: row.interval_hours ?? 24,
      baselineScanId: row.baseline_scan_id ?? null,
      consecutiveFailures: row.consecutive_failures ?? 0,
      currentScore: row.current_score,
      currentGrade: row.current_grade,
      lastState: row.last_state,
      lastScannedAt: row.last_scanned_at?.toISOString() ?? null,
      nextScanAt: row.next_scan_at?.toISOString() ?? null,
    };
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  );
}
