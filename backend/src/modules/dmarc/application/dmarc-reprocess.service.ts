import { Injectable, Logger } from '@nestjs/common';
import { DmarcDomainRepository } from '../infrastructure/dmarc-domain.repository';
import { DmarcImportRepository } from '../infrastructure/dmarc-import.repository';
import { DmarcReportRepository } from '../infrastructure/dmarc-report.repository';
import { DmarcSenderRepository } from '../infrastructure/dmarc-sender.repository';
import { DmarcJobQueueService } from './dmarc-job-queue.service';
import { DmarcReadinessService } from './dmarc-readiness.service';
import { DmarcReportLoaderService } from './dmarc-report-loader.service';
import { UnsafeDmarcReportError } from './dmarc-report-parser.service';
import { DmarcSendersService } from './dmarc-senders.service';
import { DmarcSettings } from './dmarc-settings';

/** Admin-triggered re-parse of already-processed reports with the current parser and identification rules. */
@Injectable()
export class DmarcReprocessService {
  private readonly logger = new Logger(DmarcReprocessService.name);

  constructor(
    private readonly domains: DmarcDomainRepository,
    private readonly imports: DmarcImportRepository,
    private readonly reports: DmarcReportRepository,
    private readonly senders: DmarcSenderRepository,
    private readonly loader: DmarcReportLoaderService,
    private readonly sendersService: DmarcSendersService,
    private readonly readinessService: DmarcReadinessService,
    private readonly jobQueue: DmarcJobQueueService,
    private readonly settings: DmarcSettings,
  ) {}

  /**
   * Admin: queue a reprocess of already-processed reports (one job per domain)
   * so they are re-parsed with the current identification rules. Domains that
   * already have a reprocess job waiting or running are skipped.
   */
  async requestReprocess(
    domainId?: string,
  ): Promise<{ domains: number; enqueued: number; alreadyQueued: number }> {
    const groups = await this.imports.groupProcessedDomains(domainId);
    const inFlight = await this.jobQueue.findDomainsWithReprocessInFlight();
    const requestedBefore = new Date().toISOString();
    const toEnqueue = groups.filter((g) => !inFlight.has(g.domain_id));
    const alreadyQueued = groups.length - toEnqueue.length;
    await Promise.all(
      toEnqueue.map((g) =>
        this.jobQueue.enqueueReprocess(g.domain_id, requestedBefore, 0),
      ),
    );
    const enqueued = toEnqueue.length;
    return { domains: groups.length, enqueued, alreadyQueued };
  }

  /**
   * Re-parses up to DMARC_REPROCESS_BATCH_SIZE stored reports of one domain
   * with the current parser and identification rules.
   *
   * - Each report is replaced atomically; a report that can no longer be
   *   parsed (or whose file is gone) keeps its existing data.
   * - Imports are selected by processed_at < requestedBefore and stamped with
   *   processed_at = now afterwards, so a run is resumable and never loops.
   * - Sender aggregates and the readiness snapshot are rebuilt once at the end.
   *   Sender decisions follow their sender: if re-identification removes a
   *   sender key, its decision goes with it (reported as droppedDecisions).
   */
  async reprocessDomain(input: {
    domainId: string;
    requestedBefore: Date;
    batchNumber: number;
  }): Promise<{
    outcome: 'REPROCESSED' | 'NO_DOMAIN' | 'NOTHING_TO_DO';
    reprocessed: number;
    failedKept: number;
    transientErrors: number;
    droppedDecisions: number;
    remaining: number;
  }> {
    const empty = {
      reprocessed: 0,
      failedKept: 0,
      transientErrors: 0,
      droppedDecisions: 0,
      remaining: 0,
    };
    const domain = await this.domains.findActive(input.domainId);
    if (!domain) return { outcome: 'NO_DOMAIN', ...empty };

    const imports = await this.imports.findReprocessBatch(
      domain.id,
      input.requestedBefore,
      this.settings.reprocessBatchSize(),
    );
    if (imports.length === 0)
      return { outcome: 'NOTHING_TO_DO' as const, ...empty };

    const decisionsBefore = await this.senders.countDecisions(domain.id);
    const reprocessOutcomes = await Promise.all(
      imports.map((item) =>
        this.reprocessSingleImport(item, domain.name, domain.id),
      ),
    );
    const reprocessed = reprocessOutcomes.filter(
      (o) => o === 'reprocessed',
    ).length;
    const failedKept = reprocessOutcomes.filter(
      (o) => o === 'failedKept',
    ).length;
    const transientErrors = reprocessOutcomes.filter(
      (o) => o === 'transient',
    ).length;

    let droppedDecisions = 0;
    if (reprocessed > 0) {
      await this.sendersService.aggregateSenders(domain.id);
      await this.readinessService.recalculateReadiness(domain.id, {
        persistSnapshot: true,
      });
      const decisionsAfter = await this.senders.countDecisions(domain.id);
      droppedDecisions = Math.max(0, decisionsBefore - decisionsAfter);
    }
    const remaining = await this.imports.countReprocessPending(
      domain.id,
      input.requestedBefore,
    );
    // Chain the next batch only when this one made progress (never loops on
    // reports that fail transiently every time).
    if (remaining > 0 && reprocessed + failedKept > 0) {
      await this.jobQueue.enqueueReprocess(
        domain.id,
        input.requestedBefore.toISOString(),
        input.batchNumber + 1,
      );
    }
    return {
      outcome: 'REPROCESSED',
      reprocessed,
      failedKept,
      transientErrors,
      droppedDecisions,
      remaining,
    };
  }

  private async reprocessSingleImport(
    item: { id: string; original_name: string; storage_key: string },
    domainName: string,
    domainId: string,
  ): Promise<'reprocessed' | 'failedKept' | 'transient'> {
    let outcome: 'reprocessed' | 'failedKept' = 'failedKept';
    try {
      const parsed = await this.loader.loadParsedReport(item, domainName);
      const ptrMap = await this.loader.lookupReverseDns(
        parsed.records.map((r) => r.sourceIp),
      );
      const replaced = await this.reports.persistParsed(
        item.id,
        domainId,
        parsed,
        ptrMap,
        { replaceExisting: true },
      );
      if (replaced) outcome = 'reprocessed';
    } catch (error) {
      if (!(error instanceof UnsafeDmarcReportError)) {
        this.logger.warn(
          `DMARC reprocess skipped importId=${item.id} (transient error)`,
        );
        return 'transient'; // left untouched; picked up by a later run
      }
    }
    await this.imports.touchProcessedAt(item.id);
    return outcome;
  }
}
