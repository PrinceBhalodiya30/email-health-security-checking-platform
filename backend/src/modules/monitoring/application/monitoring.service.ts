import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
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
  ) {}

  async enableMonitoring(
    organisationId: string,
    domainId: string,
    userId: string,
    intervalHours?: number,
  ) {
    await this.domainVerification.assertDomainVerified(
      domainId,
      organisationId,
    );

    const domainRow = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        organisation_id: organisationId,
        deleted_at: null,
      },
    });
    if (!domainRow) {
      throw new NotFoundException('Managed domain not found.');
    }

    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainRow.id, organisation_id: organisationId },
    });

    if (
      existing?.active &&
      (existing.status === 'ACTIVE' ||
        existing.status === 'PENDING_INITIAL_SCAN')
    ) {
      throw new ConflictException(
        `Monitoring is already active for ${domainRow.name}.`,
      );
    }

    const effectiveInterval =
      intervalHours ??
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
            next_scan_at: now,
            suspended_at: null,
            suspended_reason: null,
          },
        })
      : await this.prisma.monitoring_domains.create({
          data: {
            organisation_id: organisationId,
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
        organisation_id: organisationId,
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

    // Enqueue initial baseline scan asynchronously via BullMQ Worker
    if (typeof this.monitoringQueue?.add === 'function') {
      const idempotencyKey = `monitor-init-${record.id}-${now.getTime()}`;
      try {
        await this.monitoringQueue.add(
          MONITORING_JOBS.RUN_DOMAIN_CHECK,
          {
            monitoringDomainId: record.id,
            domainId: record.domain_id,
            organisationId: record.organisation_id,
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
    organisationId: string,
    domainId: string,
    userId: string,
    active: boolean,
  ) {
    if (active) {
      await this.domainVerification.assertDomainVerified(
        domainId,
        organisationId,
      );
    }

    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId, organisation_id: organisationId },
    });
    if (!existing) {
      throw new NotFoundException(
        'Monitoring is not configured for this domain.',
      );
    }

    const nextStatus = active
      ? existing.baseline_scan_id
        ? 'ACTIVE'
        : 'PENDING_INITIAL_SCAN'
      : 'PAUSED';

    const updated = await this.prisma.monitoring_domains.update({
      where: { id: existing.id },
      data: {
        active,
        status: nextStatus,
        ...(active
          ? {
              next_scan_at: new Date(),
              suspended_at: null,
              suspended_reason: null,
            }
          : {}),
      },
    });

    await this.prisma.audit_logs.create({
      data: {
        actor_user_id: userId,
        organisation_id: organisationId,
        action: active ? 'monitoring.resumed' : 'monitoring.paused',
        entity_type: 'monitoring_domain',
        entity_id: updated.id,
      },
    });

    return this.mapMonitoringRecord(updated);
  }

  async disableMonitoring(
    organisationId: string,
    domainId: string,
    userId: string,
  ) {
    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId, organisation_id: organisationId },
    });
    if (!existing) {
      throw new NotFoundException(
        'Monitoring is not configured for this domain.',
      );
    }

    await this.prisma.monitoring_domains.delete({ where: { id: existing.id } });

    await this.prisma.audit_logs.create({
      data: {
        actor_user_id: userId,
        organisation_id: organisationId,
        action: 'monitoring.disabled',
        entity_type: 'monitoring_domain',
        entity_id: existing.id,
      },
    });

    return { disabled: true as const };
  }

  async getMonitoringStatus(organisationId: string, domainId: string) {
    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId, organisation_id: organisationId },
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
      enabled: true,
      ...this.mapMonitoringRecord(existing),
    };
  }

  async getMonitoringHistory(
    organisationId: string,
    domainId: string,
    { page, limit }: { page: number; limit: number } = { page: 1, limit: 20 },
  ) {
    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId, organisation_id: organisationId },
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
        createdAt: h.created_at.toISOString(),
      })),
      total,
      page,
      limit,
    };
  }

  async getMonitoringFindings(
    organisationId: string,
    domainId: string,
    { page, limit }: { page: number; limit: number } = { page: 1, limit: 20 },
  ) {
    const existing = await this.prisma.monitoring_domains.findFirst({
      where: { domain_id: domainId, organisation_id: organisationId },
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
        domains_monitoring_domains_domain_id_organisation_idTodomains: {
          deleted_at: null,
          verified_at: { not: null },
        },
      },
      take: batchSize,
      orderBy: { next_scan_at: 'asc' },
    });

    const hourBucket = now.toISOString().slice(0, 13);
    let queued = 0;

    for (const item of due) {
      const idempotencyKey = `monitor-${item.id}-${hourBucket}`;
      try {
        await this.monitoringQueue.add(
          MONITORING_JOBS.RUN_DOMAIN_CHECK,
          {
            monitoringDomainId: item.id,
            domainId: item.domain_id,
            organisationId: item.organisation_id,
            domain: item.name,
            correlationId: randomUUID(),
            idempotencyKey,
            requestedAt: now.toISOString(),
          },
          { jobId: idempotencyKey },
        );
        queued += 1;
      } catch (error) {
        this.logger.warn(
          `Failed to enqueue monitoring check for domain=${item.name}: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
    }

    return queued;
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
          domains_monitoring_domains_domain_id_organisation_idTodomains: true,
        },
      });

      const domainRow =
        monitor?.domains_monitoring_domains_domain_id_organisation_idTodomains;
      if (
        !monitor ||
        !monitor.active ||
        monitor.status === 'PAUSED' ||
        monitor.status === 'SUSPENDED' ||
        !domainRow ||
        domainRow.deleted_at !== null ||
        domainRow.verified_at === null
      ) {
        return { outcome: 'skipped_inactive_or_unverified' };
      }

      const startedAt = new Date();
      const scan = await this.prisma.scans.create({
        data: {
          organisation_id: monitor.organisation_id,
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

      // Never overwrite a valid baseline with an incomplete/failed scan
      const changes = isScanFailed
        ? []
        : this.changeDetector.detectChanges(checkerResults, previousSnapshot);
      const nextSnapshot = isScanFailed
        ? previousSnapshot
        : this.changeDetector.buildSnapshot(checkerResults, previousSnapshot);
      const availabilityGaps =
        this.changeDetector.detectAvailabilityGaps(checkerResults);

      const score = scanOutcome.scores.scoreTotal;
      const grade = scanOutcome.scores.grade ?? monitor.current_grade ?? 'F';
      let state: 'HEALTHY' | 'DEGRADED' | 'FAILING' = 'HEALTHY';
      if (isScanFailed || (score !== null && score < 70)) {
        state = 'FAILING';
      } else if (score !== null && score < 90) {
        state = 'DEGRADED';
      }

      await this.prisma.$transaction(async (tx) => {
        await tx.monitoring_domains.update({
          where: { id: monitor.id },
          data: {
            status: isScanFailed
              ? monitor.baseline_scan_id
                ? 'ACTIVE'
                : 'FAILED'
              : 'ACTIVE',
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
      });

      if (!isScanFailed && changes.length > 0) {
        const alertIds = await this.createDeduplicatedAlerts(
          monitor.id,
          monitor.domain_id,
          monitor.organisation_id,
          monitor.name,
          scan.id,
          changes,
        );

        for (const alertId of alertIds) {
          await this.notificationsService.dispatchAlertNotifications(alertId);
        }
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

  private async createDeduplicatedAlerts(
    monitoringDomainId: string,
    domainId: string,
    organisationId: string,
    domainName: string,
    scanId: string,
    changes: DetectedMonitoringChange[],
  ): Promise<string[]> {
    const createdAlertIds: string[] = [];
    const cooldownMinutes =
      this.configService?.get<number>('ALERT_COOLDOWN_MINUTES', 1440) ?? 1440;
    const now = new Date();
    const cooldownUntil = new Date(now.getTime() + cooldownMinutes * 60 * 1000);

    for (const change of changes) {
      if (change.kind !== 'DEGRADED' && change.kind !== 'RECOVERED') {
        continue;
      }

      const alertType =
        change.kind === 'RECOVERED'
          ? 'RECOVERED'
          : change.checkType === 'DMARC'
            ? 'DMARC_POLICY_CHANGED'
            : change.checkType === 'BLOCKLISTS'
              ? 'BLOCKLISTED'
              : change.checkType === 'DOMAIN_EXPIRY'
                ? 'DOMAIN_EXPIRING'
                : change.checkType === 'FORGOTTEN_SERVICES'
                  ? 'FORGOTTEN_SERVICE'
                  : 'DNS_RECORD_CHANGED';

      const severity =
        change.kind === 'RECOVERED'
          ? 'LOW'
          : change.newStatus === 'FAIL'
            ? 'HIGH'
            : 'MEDIUM';

      const dedupeKey = sha256Hex(
        `${monitoringDomainId}:${alertType}:${change.checkType}:${change.newStatus}:${change.newValue ?? 'null'}`,
      );

      const existing = await this.prisma.alerts.findUnique({
        where: { dedupe_key: dedupeKey },
      });
      if (
        existing &&
        (!existing.cooldown_until || existing.cooldown_until > now)
      ) {
        continue;
      }

      const title =
        change.kind === 'RECOVERED'
          ? `${domainName}: ${change.checkType} recovered`
          : `${domainName}: ${change.checkType} changed to ${change.newStatus}`;

      const body =
        change.kind === 'RECOVERED'
          ? `${change.checkType} for ${domainName} improved from ${change.previousStatus} to ${change.newStatus}.`
          : `${change.checkType} for ${domainName} changed from ${change.previousStatus} to ${change.newStatus}.`;

      const recommendedAction =
        change.kind === 'RECOVERED'
          ? 'No action required. Continue monitoring.'
          : `Review the ${change.checkType} DNS record for ${domainName} and verify whether this change was authorized.`;

      const alert = existing
        ? await this.prisma.alerts.update({
            where: { id: existing.id },
            data: {
              lifecycle_status: 'OPEN',
              status: 'PENDING',
              title,
              body,
              recommended_action: recommendedAction,
              related_scan_id: scanId,
              cooldown_until: cooldownUntil,
              payload: change as unknown as Prisma.InputJsonValue,
            },
          })
        : await this.prisma.alerts.create({
            data: {
              organisation_id: organisationId,
              domain_id: domainId,
              monitoring_domain_id: monitoringDomainId,
              category: 'MONITORING',
              type: alertType,
              severity,
              lifecycle_status: 'OPEN',
              title,
              body,
              recommended_action: recommendedAction,
              related_scan_id: scanId,
              cooldown_until: cooldownUntil,
              payload: change as unknown as Prisma.InputJsonValue,
              dedupe_key: dedupeKey,
            },
          });
      createdAlertIds.push(alert.id);
    }

    return createdAlertIds;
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
