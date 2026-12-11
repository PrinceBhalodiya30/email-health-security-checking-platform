import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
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
/** Shortest allowed cadence: each run performs many external DNS/TLS probes. */
export const ALLOWED_INTERVAL_HOURS = [6, 12, 24, 72, 168] as const;
/** Minimum gap between two manual "Check now" runs of the same domain. */
const MIN_MANUAL_RUN_GAP_MS = 5 * 60 * 1000;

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
    .sort();
}

@Injectable()
export class MonitoringService {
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
    @Optional()
    private readonly workspaceAccess?: WorkspaceAccessService,
  ) {}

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

    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainRow.id, user_id: userId },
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
            subscription_id: null,
            domain_id: domainRow.id,
            name: domainRow.name,
            active: true,
            status: 'PENDING_INITIAL_SCAN',
            interval_hours: effectiveInterval,
            next_scan_at: now,
          },
        });

    await this.prisma.audit_logs.create({
      data: {
        actor_user_id: userId,
        action: 'monitoring.enabled',
        entity_type: 'monitoring_domain',
        entity_id: record.id,
        after: {
          domain: domainRow.name,
          intervalHours: effectiveInterval,
          status: record.status,
        },
      },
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
          {
            monitoringDomainId: record.id,
            domainId: record.domain_id,
            userId: record.user_id,
            domain: record.name,
            correlationId: randomUUID(),
            idempotencyKey,
            requestedAt: now.toISOString(),
          },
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
    await this.assertManagedDomain(domainId, userId, true);
    if (active) {
      await this.domainVerification.assertDomainVerified(domainId, userId);
    }

    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId, user_id: userId },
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
      data: {
        actor_user_id: userId,
        action: active ? 'monitoring.resumed' : 'monitoring.paused',
        entity_type: 'monitoring_domain',
        entity_id: updated.id,
      },
    });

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

    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domain.id, user_id: userId },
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
      data: {
        actor_user_id: userId,
        action: 'monitoring.schedule_updated',
        entity_type: 'monitoring_domain',
        entity_id: updated.id,
        before: { intervalHours: existing.interval_hours },
        after: { intervalHours, active: existing.active },
      },
    });

    return this.mapMonitoringRecord(updated);
  }

  /**
   * Starts a check right now without changing the configured schedule. The
   * result is stored like any scheduled run; the next scheduled time is then
   * counted from this run.
   */
  async runMonitoringNow(domainId: string, userId: string) {
    await this.domainVerification.assertDomainVerified(domainId, userId);
    await this.assertManagedDomain(domainId, userId, true);
    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId, user_id: userId },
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
        {
          monitoringDomainId: existing.id,
          domainId: existing.domain_id,
          userId: existing.user_id,
          domain: existing.name,
          correlationId: randomUUID(),
          idempotencyKey,
          requestedAt: now.toISOString(),
        },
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
      data: {
        actor_user_id: userId,
        action: 'monitoring.run_now',
        entity_type: 'monitoring_domain',
        entity_id: existing.id,
      },
    });

    return { queued: true as const, requestedAt: now.toISOString() };
  }

  async disableMonitoring(domainId: string, userId: string) {
    await this.assertManagedDomain(domainId, userId, true);
    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId, user_id: userId },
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
      data: {
        actor_user_id: userId,
        action: 'monitoring.disabled',
        entity_type: 'monitoring_domain',
        entity_id: existing.id,
      },
    });

    return { disabled: true as const };
  }

  async getMonitoringStatus(userId: string, domainId: string) {
    await this.assertManagedDomain(domainId, userId, false);
    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId, user_id: userId },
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

  async getMonitoringHistory(
    userId: string,
    domainId: string,
    pagination?: { page: number; limit: number },
  ) {
    await this.assertManagedDomain(domainId, userId, false);
    const page = pagination?.page ?? 1;
    const limit = pagination?.limit ?? 20;
    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId, user_id: userId },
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
      where: { domain_id: domainId, user_id: userId },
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

  async enqueueDueMonitoringScans(batchSize = 25): Promise<number> {
    const now = new Date();
    const due = await this.prisma.monitoring_domains.findMany({
      where: {
        active: true,
        status: { in: ['ACTIVE', 'PENDING_INITIAL_SCAN', 'FAILED'] },
        OR: [{ next_scan_at: null }, { next_scan_at: { lte: now } }],
        domains_monitoring_domains_domain_idTodomains: {
          deleted_at: null,
          verified_at: { not: null },
        },
      },
      take: batchSize,
      orderBy: { next_scan_at: 'asc' },
    });

    const hourBucket = now.toISOString().slice(0, 13);
    const results = await Promise.all(
      due.map(async (item) => {
        // One job per scheduled occurrence: next_scan_at changes after every
        // run/resume, so duplicates are still prevented but a resume or
        // schedule change inside the same hour is not swallowed by a stale job.
        const occurrence = item.next_scan_at?.getTime() ?? hourBucket;
        const idempotencyKey = `monitor-${item.id}-${occurrence}`;
        try {
          await this.monitoringQueue.add(
            MONITORING_JOBS.RUN_DOMAIN_CHECK,
            {
              monitoringDomainId: item.id,
              domainId: item.domain_id,
              userId: item.user_id,
              domain: item.name,
              correlationId: randomUUID(),
              idempotencyKey,
              requestedAt: now.toISOString(),
            },
            { jobId: idempotencyKey },
          );
          return true;
        } catch (error) {
          this.logger.warn(
            `Failed to enqueue monitoring check for domain=${item.name}: ${error instanceof Error ? error.message : 'unknown'}`,
          );
          return false;
        }
      }),
    );

    return results.filter(Boolean).length;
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

      const domainRow = monitor?.domains_monitoring_domains_domain_idTodomains;
      if (
        !monitor?.active ||
        monitor.status === 'PAUSED' ||
        monitor.status === 'SUSPENDED' ||
        domainRow?.deleted_at !== null ||
        domainRow?.verified_at === null
      ) {
        return { outcome: 'skipped_inactive_or_unverified' };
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

      const checkerResults = persistedChecks.map((c) => {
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
            typeof details.errorReason === 'string'
              ? details.errorReason
              : null,
        };
      }) as unknown as CheckerResult[];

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
                ? scan.id
                : monitor.baseline_scan_id,
            consecutive_failures: isScanFailed
              ? monitor.consecutive_failures + 1
              : 0,
            previous_grade: monitor.current_grade,
            current_score: isScanFailed ? monitor.current_score : score,
            current_grade: isScanFailed
              ? monitor.current_grade
              : scanOutcome.scores.grade,
            last_state: state,
            last_good_state: nextSnapshot as Prisma.InputJsonValue,
            last_scanned_at: now,
            next_scan_at: nextScanAt,
          },
        });

        const history = await tx.monitoring_history.create({
          data: {
            monitoring_domain_id: monitor.id,
            scan_id: scan.id,
            score,
            grade,
            state,
            changes: changes as unknown as Prisma.InputJsonValue,
          },
        });

        await this.persistMonitoringFindings(tx, {
          monitoringDomainId: monitor.id,
          monitoringHistoryId: history.id,
          scanId: scan.id,
          domainName: monitor.name,
          changes,
          availabilityGaps,
        });

        if (!isScanFailed) {
          newlyObservedLookalikes = await this.persistLookalikeObservations(
            tx,
            monitor.domain_id,
            checkerResults,
            now,
          );
        }
      });

      if (
        !isScanFailed &&
        (changes.length > 0 ||
          newlyObservedLookalikes.length > 0 ||
          monitor.current_score !== null ||
          nameservers.length > 0)
      ) {
        const changeAlertIds =
          changes.length > 0
            ? await this.createDeduplicatedAlerts(
                monitor.id,
                monitor.domain_id,
                monitor.user_id,
                monitor.name,
                scan.id,
                changes,
              )
            : [];
        const lookalikeAlertIds =
          newlyObservedLookalikes.length > 0
            ? await this.createNewLookalikeAlerts(
                monitor.id,
                monitor.domain_id,
                monitor.user_id,
                monitor.name,
                scan.id,
                newlyObservedLookalikes,
              )
            : [];
        const scoreAlertIds =
          typeof score === 'number' && monitor.current_score !== null
            ? await this.createScoreChangeAlerts(
                monitor.id,
                monitor.domain_id,
                monitor.user_id,
                monitor.name,
                scan.id,
                monitor.current_score,
                score,
              )
            : [];
        const nameserverAlertIds =
          nameservers.length > 0
            ? await this.createNameserverChangeAlert(
                monitor.id,
                monitor.domain_id,
                monitor.user_id,
                monitor.name,
                scan.id,
                previousSnapshot?.NAMESERVERS?.normalizedValue ?? null,
                nameservers.join(', '),
              )
            : [];
        const expiryAlertIds = await this.createExpiryThresholdAlerts(
          monitor.id,
          monitor.domain_id,
          monitor.user_id,
          monitor.name,
          scan.id,
          checkerResults,
        );

        await Promise.all(
          [
            ...changeAlertIds,
            ...lookalikeAlertIds,
            ...scoreAlertIds,
            ...nameserverAlertIds,
            ...expiryAlertIds,
          ].map((alertId) =>
            Promise.all([
              this.notificationsService.dispatchAlertNotifications(alertId),
              this.notificationsService.dispatchWebhookNotifications(alertId),
            ]),
          ),
        );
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

  async recoverStaleMonitoringRuns(maxAgeMinutes = 30): Promise<number> {
    const cutoff = new Date(Date.now() - maxAgeMinutes * 60 * 1000);
    const result = await this.prisma.scans.updateMany({
      where: {
        source: 'MONITOR',
        status: 'RUNNING',
        started_at: { lt: cutoff },
      },
      data: {
        status: 'FAILED',
        failure_reason: 'Recovered stale monitoring scan after worker timeout',
        completed_at: new Date(),
      },
    });
    return result.count;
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
          RECORD_CHANGE_ALERT_CHECKS.has(change.checkType)),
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
    const title = isRecovered
      ? `${input.domainName}: ${change.checkType} recovered`
      : isRecordChange
        ? `${input.domainName}: ${change.checkType} record changed`
        : `${input.domainName}: ${change.checkType} changed to ${change.newStatus}`;
    const body = isRecovered
      ? `${change.checkType} for ${input.domainName} improved from ${change.previousStatus} to ${change.newStatus}.`
      : isRecordChange
        ? `${change.checkType} for ${input.domainName} changed from "${change.previousValue ?? 'not set'}" to "${change.newValue ?? 'not set'}". The check status is still ${change.newStatus}.`
        : `${change.checkType} for ${input.domainName} changed from ${change.previousStatus} to ${change.newStatus}.`;
    const recommendedAction = isRecovered
      ? 'No action required. Continue monitoring.'
      : `Review the ${change.checkType} DNS record for ${input.domainName} and verify whether this change was authorized.`;

    const alert = existing
      ? await this.prisma.alerts.update({
          where: { id: existing.id },
          data: {
            lifecycle_status: 'OPEN',
            status: 'PENDING',
            title,
            body,
            recommended_action: recommendedAction,
            related_scan_id: input.scanId,
            cooldown_until: cooldownUntil,
            payload: change as unknown as Prisma.InputJsonValue,
          },
        })
      : await this.prisma.alerts.create({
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

    return alert.id;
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
      (!existing.cooldown_until || existing.cooldown_until > now)
    ) {
      return null;
    }

    const alert = existing
      ? await this.prisma.alerts.update({
          where: { id: existing.id },
          data: {
            lifecycle_status: 'OPEN',
            status: 'PENDING',
            title: input.title,
            body: input.body,
            recommended_action: input.recommendedAction,
            related_scan_id: input.scanId,
            cooldown_until: cooldownUntil,
            payload: input.payload as Prisma.InputJsonValue,
          },
        })
      : await this.prisma.alerts.create({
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
    const alertId = await this.createCustomMonitoringAlert({
      monitoringDomainId,
      domainId,
      userId,
      domainName,
      scanId,
      dedupeKey: `score:${improved ? 'improved' : 'dropped'}:${previousScore}:${newScore}`,
      type: improved ? 'RECOVERED' : 'SCORE_DROPPED',
      severity: improved ? 'LOW' : newScore < 70 ? 'HIGH' : 'MEDIUM',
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

  private async createExpiryThresholdAlerts(
    monitoringDomainId: string,
    domainId: string,
    userId: string,
    domainName: string,
    scanId: string,
    checkerResults: CheckerResult[],
  ): Promise<string[]> {
    const alertIds: string[] = [];
    for (const checkType of ['DOMAIN_EXPIRY', 'TLS_CERTIFICATE'] as const) {
      const expiryResult = checkerResults.find(
        (result) => result.checkType === checkType,
      );
      if (!expiryResult) {
        continue;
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
      if (
        !expiresAt ||
        daysRemaining === null ||
        expiryResult.logicalStatus === 'NOT_ASSESSED' ||
        expiryResult.logicalStatus === 'ERROR'
      ) {
        continue;
      }

      for (const threshold of [30, 14, 7, 1]) {
        if (daysRemaining > threshold) {
          continue;
        }
        const isTls = checkType === 'TLS_CERTIFICATE';
        const alertId = await this.createCustomMonitoringAlert({
          monitoringDomainId,
          domainId,
          userId,
          domainName,
          scanId,
          dedupeKey: `${checkType.toLowerCase()}:${expiresAt}:${threshold}`,
          type: 'DOMAIN_EXPIRING',
          severity: threshold <= 7 ? 'HIGH' : 'MEDIUM',
          title: `${domainName}: ${isTls ? 'TLS certificate' : 'domain'} expires in ${threshold} days or less`,
          body: `${domainName} ${isTls ? 'TLS certificate' : 'domain registration'} expires ${expiresAt}; ${daysRemaining} day(s) remain.`,
          recommendedAction: isTls
            ? 'Renew or replace the HTTPS certificate and deploy it to the serving host.'
            : 'Enable or verify domain auto-renewal with the registrar.',
          payload: { checkType, expiresAt, daysRemaining, threshold },
        });
        if (alertId) {
          alertIds.push(alertId);
        }
      }
    }
    return alertIds;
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
        user_id: userId,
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
    status: 'NEW' | 'REVIEWED' | 'DISMISSED' | 'REPORTED' | 'TAKEN_DOWN',
  ) {
    await this.assertManagedDomain(domainId, userId, true);
    const domainRow = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        user_id: userId,
        deleted_at: null,
      },
      select: { id: true },
    });
    if (!domainRow) {
      throw new NotFoundException('Managed domain not found.');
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
      data: {
        actor_user_id: userId,
        action: 'monitoring.lookalike_status_updated',
        entity_type: 'lookalike_domain',
        entity_id: updated.id,
        before: { status: existing.status },
        after: { status: updated.status },
      },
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
    const cooldownMinutes =
      this.configService?.get<number>('ALERT_COOLDOWN_MINUTES', 1440) ?? 1440;
    const now = new Date();
    const cooldownUntil = new Date(now.getTime() + cooldownMinutes * 60 * 1000);

    const createdIds = await Promise.all(
      newlyObserved.map(async (sig) => {
        const dedupeKey = sha256Hex(
          `${monitoringDomainId}:LOOKALIKE_DOMAIN:${sig.candidate}`,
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

        const regNote = sig.registeredAt
          ? ` Registered on ${new Date(sig.registeredAt).toISOString().slice(0, 10)}.`
          : '';
        const mxNote = sig.hasMx
          ? ' MX records are active (can receive email).'
          : '';
        const alert = existing
          ? await this.prisma.alerts.update({
              where: { id: existing.id },
              data: {
                lifecycle_status: 'OPEN',
                status: 'PENDING',
                title: `${domainName}: New lookalike domain detected (${sig.candidate})`,
                body: `Newly observed active lookalike domain ${sig.candidate} (${sig.kind}).${mxNote}${regNote}`,
                recommended_action:
                  'Verify whether you own this domain. If unauthorized, monitor for impersonation or initiate registrar takedown.',
                related_scan_id: scanId,
                cooldown_until: cooldownUntil,
                payload: sig,
              },
            })
          : await this.prisma.alerts.create({
              data: {
                user_id: userId,
                domain_id: domainId,
                monitoring_domain_id: monitoringDomainId,
                category: 'MONITORING',
                type: 'LOOKALIKE_DOMAIN',
                severity: sig.hasMx ? 'HIGH' : 'MEDIUM',
                lifecycle_status: 'OPEN',
                title: `${domainName}: New lookalike domain detected (${sig.candidate})`,
                body: `Newly observed active lookalike domain ${sig.candidate} (${sig.kind}).${mxNote}${regNote}`,
                recommended_action:
                  'Verify whether you own this domain. If unauthorized, monitor for impersonation or initiate registrar takedown.',
                related_scan_id: scanId,
                cooldown_until: cooldownUntil,
                payload: sig,
                dedupe_key: dedupeKey,
              },
            });
        return alert.id;
      }),
    );

    return createdIds.filter((id): id is string => id !== null);
  }

  private async acquireDomainLock(
    monitoringDomainId: string,
  ): Promise<string | null> {
    if (!this.redisService) {
      return null;
    }
    try {
      const client = this.redisService.getClient();
      const token = randomUUID();
      const result = await client.set(
        `lock:monitoring:domain:${monitoringDomainId}`,
        token,
        'PX',
        120_000,
        'NX',
      );
      return result === 'OK' ? token : 'LOCKED';
    } catch {
      return null;
    }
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
      const workspaceId =
        await this.workspaceAccess.getActiveWorkspaceId(userId);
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
