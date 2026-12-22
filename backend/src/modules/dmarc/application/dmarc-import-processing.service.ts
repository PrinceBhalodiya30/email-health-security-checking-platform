import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  STORAGE_PORT,
  StoragePort,
} from '../../../infrastructure/storage/storage.port';
import { DmarcDomainRepository } from '../infrastructure/dmarc-domain.repository';
import { DmarcImportRepository } from '../infrastructure/dmarc-import.repository';
import { DmarcReportRepository } from '../infrastructure/dmarc-report.repository';
import { DmarcAccessService } from './dmarc-access.service';
import { DmarcAlertsService } from './dmarc-alerts.service';
import { DmarcJobQueueService } from './dmarc-job-queue.service';
import { DmarcReadinessService } from './dmarc-readiness.service';
import { DmarcReportLoaderService } from './dmarc-report-loader.service';
import { UnsafeDmarcReportError } from './dmarc-report-parser.service';
import { DmarcSendersService } from './dmarc-senders.service';

/**
 * The import lifecycle after a report is stored: worker processing, admin
 * retry, the stuck-import recovery sweep, retention purge, and import/report history.
 */
@Injectable()
export class DmarcImportProcessingService {
  private readonly logger = new Logger(DmarcImportProcessingService.name);

  constructor(
    private readonly domains: DmarcDomainRepository,
    private readonly imports: DmarcImportRepository,
    private readonly reports: DmarcReportRepository,
    private readonly access: DmarcAccessService,
    private readonly loader: DmarcReportLoaderService,
    private readonly sendersService: DmarcSendersService,
    private readonly readinessService: DmarcReadinessService,
    private readonly alerts: DmarcAlertsService,
    private readonly jobQueue: DmarcJobQueueService,
    @Inject(STORAGE_PORT)
    private readonly storage: StoragePort,
  ) {}

  /**
   * Admin retry of a FAILED import (e.g. a transient parse/storage error).
   * Atomically moves FAILED -> QUEUED (so a double click cannot enqueue
   * twice), then replaces any retained failed BullMQ job with the same id.
   * If the queue is down the row stays QUEUED and the recovery sweep picks it
   * up, so nothing is lost.
   */
  async retryFailedImport(
    importId: string,
  ): Promise<{ importId: string; status: 'QUEUED'; enqueued: boolean }> {
    const row = await this.imports.findForRetry(importId);
    if (!row) {
      throw new NotFoundException('DMARC import not found.');
    }
    if (row.status !== 'FAILED') {
      throw new ConflictException(
        `Only FAILED imports can be retried; this one is ${row.status}.`,
      );
    }
    const claimed = await this.imports.claimFailedForRetry(row.id);
    if (claimed.count === 0) {
      throw new ConflictException('Import is already being retried.');
    }
    try {
      await this.jobQueue.enqueueImport(
        { importId: row.id, domainId: row.domain_id, userId: row.user_id },
        { replaceFinished: true },
      );
      return { importId: row.id, status: 'QUEUED', enqueued: true };
    } catch {
      return { importId: row.id, status: 'QUEUED', enqueued: false };
    }
  }

  /**
   * Recovery sweep (worker, every 5 min). Imports left QUEUED/RECEIVED (Redis
   * was down or the process died between insert and enqueue) or PROCESSING (the
   * worker died mid-import) for longer than `minAgeMinutes` are re-enqueued.
   * Imports older than `maxAgeHours` are marked FAILED/STUCK_TIMEOUT so they
   * never stay pending forever. Safe to run concurrently: the jobId is
   * deterministic and processImport is idempotent.
   */
  async recoverStuckImports(input: {
    batchSize: number;
    minAgeMinutes: number;
    maxAgeHours: number;
  }): Promise<{ requeued: number; expired: number; failedToEnqueue: number }> {
    const now = Date.now();
    const minCutoff = new Date(now - input.minAgeMinutes * 60_000);
    const maxCutoff = new Date(now - input.maxAgeHours * 3_600_000);
    const stuck = await this.imports.findStuck(
      minCutoff,
      Math.max(1, Math.min(input.batchSize, 500)),
    );
    const outcomes = await Promise.all(
      stuck.map((item) => this.recoverSingleStuckImport(item, maxCutoff)),
    );
    const requeued = outcomes.filter((o) => o === 'requeued').length;
    const expired = outcomes.filter((o) => o === 'expired').length;
    const failedToEnqueue = outcomes.filter((o) => o === 'failed').length;
    if (requeued + expired + failedToEnqueue > 0) {
      this.logger.log(
        `DMARC recovery sweep requeued=${requeued} expired=${expired} failedToEnqueue=${failedToEnqueue}`,
      );
    }
    return { requeued, expired, failedToEnqueue };
  }

  private async recoverSingleStuckImport(
    item: {
      id: string;
      domain_id: string;
      user_id: string;
      status: string;
      received_at: Date;
      processing_started_at: Date | null;
    },
    maxCutoff: Date,
  ): Promise<'expired' | 'requeued' | 'failed' | 'noop'> {
    const pendingSince =
      item.status === 'PROCESSING'
        ? (item.processing_started_at ?? item.received_at)
        : item.received_at;
    if (pendingSince < maxCutoff) {
      await this.imports.markStuckTimedOut(item.id);
      return 'expired';
    }
    try {
      const outcome = await this.jobQueue.enqueueImport(
        { importId: item.id, domainId: item.domain_id, userId: item.user_id },
        { replaceFinished: true },
      );
      if (outcome !== 'ENQUEUED') return 'noop';
      if (item.status !== 'QUEUED') {
        await this.imports.markQueued(item.id);
      }
      return 'requeued';
    } catch (error) {
      this.logger.warn(
        `DMARC recovery could not enqueue importId=${item.id} (${error instanceof Error ? error.message : 'unknown error'})`,
      );
      return 'failed';
    }
  }

  async listImports(domainId: string, userId: string) {
    await this.access.assertDomain(domainId, userId);
    const imports = await this.imports.listForDomain(domainId);
    return imports.map((item) => ({
      id: item.id,
      status: item.status,
      originalName: item.original_name,
      source: item.source,
      errorCode: item.error_code,
      errorDetail: item.error_detail,
      receivedAt: item.received_at,
      processedAt: item.processed_at,
    }));
  }

  async listReports(domainId: string, userId: string) {
    await this.access.assertDomain(domainId, userId);
    const reports = await this.reports.listWithRecords(domainId);
    return reports.map((report) => ({
      id: report.id,
      orgName: report.org_name,
      reportId: report.report_id,
      beginDate: report.begin_date,
      endDate: report.end_date,
      publishedPolicy: report.published_policy,
      records: report.dmarc_report_records.map((record) => ({
        sourceIp: record.source_ip,
        messageCount: record.message_count,
        disposition: record.disposition,
        spfDomain: record.spf_domain,
        spfResult: record.spf_result,
        spfAligned: record.spf_aligned,
        dkimDomains: record.dkim_domains,
        dkimResult: record.dkim_result,
        dkimAligned: record.dkim_aligned,
        dmarcPass: record.dmarc_pass,
        providerHint: record.provider_hint,
      })),
    }));
  }

  /**
   * `finalAttempt` is false while the queue still has retries left for this
   * job. A transient failure then returns the import to QUEUED instead of
   * FAILED, so the UI never shows a failure for something that is about to be
   * retried. The default (true) is the terminal behaviour.
   */
  async processImport(
    importId: string,
    options: { finalAttempt?: boolean } = {},
  ) {
    const finalAttempt = options.finalAttempt ?? true;
    const importRow = await this.imports.findById(importId);
    if (!importRow) return { outcome: 'NOT_FOUND' };
    if (importRow.status === 'PROCESSED' || importRow.status === 'DUPLICATE')
      return { outcome: 'ALREADY_PROCESSED' };

    // Queued inbound imports re-check the entitlement: cancellation stops continuous processing.
    // The stored report stays (retention applies); only the recurring processing is withheld.
    if (
      importRow.source === 'INBOUND_EMAIL' &&
      !(await this.access.isContinuousDmarcEntitled(importRow.domain_id))
    ) {
      await this.imports.markFailed(
        importId,
        'NOT_ENTITLED',
        'Continuous DMARC processing requires Protect.',
      );
      return { outcome: 'SKIPPED_NOT_ENTITLED', permanent: true };
    }

    await this.imports.markProcessing(importId);
    try {
      return await this.executeImportPipeline(importRow);
    } catch (error) {
      const unsafe = error instanceof UnsafeDmarcReportError;
      if (!unsafe && !finalAttempt) {
        await this.imports.markQueued(importId);
        this.logger.warn(
          `DMARC report processing hit a transient error; retry pending importId=${importId}`,
        );
        throw error;
      }
      const message =
        error instanceof Error ? error.message : 'DMARC report parsing failed.';
      await this.imports.markFailed(
        importId,
        unsafe ? 'INVALID_REPORT' : 'PROCESSING_FAILED',
        unsafe ? message : 'DMARC report processing failed.',
      );
      this.logger.error(
        `DMARC report processing failed importId=${importId} code=${unsafe ? 'INVALID_REPORT' : 'PROCESSING_FAILED'}`,
      );
      if (unsafe) return { outcome: 'FAILED', permanent: true };
      throw error;
    }
  }

  private async executeImportPipeline(importRow: {
    id: string;
    domain_id: string;
    original_name: string;
    storage_key: string;
  }) {
    const domain = await this.domains.findIdAndName(importRow.domain_id);
    if (!domain)
      throw new BadRequestException('Managed domain no longer exists.');
    const parsed = await this.loader.loadParsedReport(importRow, domain.name);

    // A previous attempt may have committed this import's report and then
    // failed in a later step (sender aggregation, readiness). That report is
    // not a duplicate of anything: resume after the persist step.
    const ownReport = await this.reports.findByImportId(importRow.id);

    if (!ownReport) {
      const duplicateReport = await this.reports.findDuplicate(
        domain.id,
        parsed,
        importRow.id,
      );
      if (duplicateReport) {
        await this.imports.markDuplicate(
          importRow.id,
          duplicateReport.import_id,
        );
        return { outcome: 'DUPLICATE' };
      }

      const ptrMap = await this.loader.lookupReverseDns(
        parsed.records.map((r) => r.sourceIp),
      );

      const persisted = await this.reports.persistParsed(
        importRow.id,
        domain.id,
        parsed,
        ptrMap,
      );
      if (!persisted) {
        await this.imports.markDuplicate(importRow.id, null);
        return { outcome: 'DUPLICATE' };
      }
    }

    await this.sendersService.aggregateSenders(domain.id);
    await this.readinessService.recalculateReadiness(domain.id, {
      persistSnapshot: true,
    });
    await this.alerts.raiseSenderAlerts(domain.id, domain.name, importRow.id);
    await this.imports.markProcessed(importRow.id);
    this.logger.log(
      `DMARC report processed importId=${importRow.id} domainId=${domain.id}`,
    );
    return { outcome: 'PROCESSED' };
  }

  /** Retention purge: deletes expired stored reports, then rebuilds the sender aggregates they fed. */
  async purgeExpiredImports(
    batchSize = 500,
  ): Promise<{ deletedCount: number }> {
    const expired = await this.imports.findExpired(
      Math.max(1, Math.min(batchSize, 5000)),
    );
    if (expired.length === 0) return { deletedCount: 0 };

    // Only rows whose stored object was actually deleted are removed from the
    // database; a failed storage delete keeps the row so the next purge retries
    // it instead of orphaning the stored report.
    const settled = await Promise.allSettled(
      expired.map((item) => this.storage.deleteObject(item.storage_key)),
    );
    const deletable = expired.filter(
      (_, i) => settled[i].status === 'fulfilled',
    );
    const failedCount = expired.length - deletable.length;
    if (failedCount > 0) {
      this.logger.warn(
        `DMARC purge: ${failedCount} stored report(s) could not be deleted; their rows are kept for retry`,
      );
    }
    if (deletable.length === 0) return { deletedCount: 0 };
    await this.imports.deleteByIds(deletable.map((item) => item.id));
    // Sender aggregates are derived from report records. Cascade-deleted
    // records must not leave stale per-sender totals (or whole senders) behind.
    const affectedDomains = [
      ...new Set(deletable.map((item) => item.domain_id)),
    ];
    await Promise.all(
      affectedDomains.map((domainId) =>
        this.sendersService.aggregateSenders(domainId),
      ),
    );
    return { deletedCount: deletable.length };
  }
}
