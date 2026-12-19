import { Processor } from '@nestjs/bullmq';
import { InstrumentedWorkerHost } from '../../infrastructure/queue/instrumented-worker-host';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import { withJobTimeout } from '../../infrastructure/queue/job-timeout';
import {
  DMARC_BATCH_JOB_TIMEOUT_MS,
  DMARC_IMPORT_JOB_TIMEOUT_MS,
  DMARC_REPORT_JOBS,
  DMARC_REPORTS_QUEUE,
} from '../../infrastructure/queue/queue.constants';
import {
  ProcessDmarcReportPayload,
  ReprocessDmarcDomainPayload,
  PurgeExpiredDmarcReportsPayload,
  RecoverStuckDmarcImportsPayload,
} from '../../infrastructure/queue/queue.types';
import { DmarcService } from '../../modules/dmarc/application/dmarc.service';

type DmarcJob = Job<
  | ProcessDmarcReportPayload
  | PurgeExpiredDmarcReportsPayload
  | RecoverStuckDmarcImportsPayload
  | ReprocessDmarcDomainPayload
>;

interface DmarcJobResult {
  outcome: string;
  deletedCount?: number;
  requeued?: number;
  expired?: number;
  reprocessed?: number;
  remaining?: number;
}

@Processor(DMARC_REPORTS_QUEUE, { concurrency: 2 })
export class DmarcReportProcessor extends InstrumentedWorkerHost<
  DmarcJob,
  DmarcJobResult
> {
  private readonly logger = new Logger(DmarcReportProcessor.name);

  constructor(private readonly dmarcService: DmarcService) {
    super();
  }

  protected async runJob(job: DmarcJob): Promise<DmarcJobResult> {
    const timeoutMs =
      job.name === DMARC_REPORT_JOBS.PROCESS_IMPORT
        ? DMARC_IMPORT_JOB_TIMEOUT_MS
        : DMARC_BATCH_JOB_TIMEOUT_MS;
    return withJobTimeout(
      this.handle(job),
      timeoutMs,
      `${job.name}#${job.id ?? 'n/a'}`,
    );
  }

  private async handle(job: DmarcJob): Promise<DmarcJobResult> {
    if (job.name === DMARC_REPORT_JOBS.REPROCESS_DOMAIN) {
      const data = job.data as ReprocessDmarcDomainPayload;
      const requestedBefore = new Date(data?.requestedBefore ?? '');
      if (
        !data?.domainId ||
        Number.isNaN(requestedBefore.getTime()) ||
        !Number.isInteger(data.batchNumber) ||
        !data.correlationId ||
        !data.idempotencyKey
      ) {
        throw new UnrecoverableError('DMARC reprocess job payload is invalid.');
      }
      const result = await this.dmarcService.reprocessDomain({
        domainId: data.domainId,
        requestedBefore,
        batchNumber: data.batchNumber,
      });
      this.logger.log(
        `DMARC reprocess domainId=${data.domainId} batch=${data.batchNumber} reprocessed=${result.reprocessed} failedKept=${result.failedKept} remaining=${result.remaining}`,
      );
      return {
        outcome: result.outcome,
        reprocessed: result.reprocessed,
        remaining: result.remaining,
      };
    }
    if (job.name === DMARC_REPORT_JOBS.RECOVER_STUCK_IMPORTS) {
      const data = job.data as RecoverStuckDmarcImportsPayload;
      if (
        !data?.batchSize ||
        !data.minAgeMinutes ||
        !data.maxAgeHours ||
        !data.correlationId ||
        !data.idempotencyKey
      ) {
        throw new UnrecoverableError('DMARC recovery job payload is invalid.');
      }
      const result = await this.dmarcService.recoverStuckImports({
        batchSize: data.batchSize,
        minAgeMinutes: data.minAgeMinutes,
        maxAgeHours: data.maxAgeHours,
      });
      return { outcome: 'RECOVERED', ...result };
    }
    if (job.name === DMARC_REPORT_JOBS.PURGE_EXPIRED) {
      const data = job.data as PurgeExpiredDmarcReportsPayload;
      if (!data?.batchSize || !data.correlationId || !data.idempotencyKey) {
        throw new UnrecoverableError('DMARC purge job payload is invalid.');
      }
      const result = await this.dmarcService.purgeExpiredImports(
        data.batchSize,
      );
      return { outcome: 'PURGED', deletedCount: result.deletedCount };
    }
    if (job.name !== DMARC_REPORT_JOBS.PROCESS_IMPORT) {
      throw new UnrecoverableError(`Unsupported DMARC job: ${job.name}`);
    }
    const data = job.data as ProcessDmarcReportPayload;
    if (
      !data?.importId ||
      !data.domainId ||
      !data.userId ||
      !data.correlationId ||
      !data.idempotencyKey
    ) {
      throw new UnrecoverableError('DMARC report job payload is invalid.');
    }
    // While BullMQ still has retries for this job a transient failure must not
    // leave the import in FAILED.
    const finalAttempt = job.attemptsMade + 1 >= (job.opts?.attempts ?? 1);
    const result = await this.dmarcService.processImport(data.importId, {
      finalAttempt,
    });
    this.logger.log(
      `DMARC report job completed importId=${data.importId} outcome=${result.outcome}`,
    );
    if ('permanent' in result && result.permanent) {
      throw new UnrecoverableError('DMARC report is permanently invalid.');
    }
    return { outcome: result.outcome };
  }
}
