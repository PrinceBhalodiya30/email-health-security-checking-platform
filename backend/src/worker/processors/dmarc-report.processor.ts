import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import {
  DMARC_REPORT_JOBS,
  DMARC_REPORTS_QUEUE,
} from '../../infrastructure/queue/queue.constants';
import {
  ProcessDmarcReportPayload,
  PurgeExpiredDmarcReportsPayload,
} from '../../infrastructure/queue/queue.types';
import { DmarcService } from '../../modules/dmarc/application/dmarc.service';

@Processor(DMARC_REPORTS_QUEUE, { concurrency: 2 })
export class DmarcReportProcessor extends WorkerHost {
  private readonly logger = new Logger(DmarcReportProcessor.name);

  constructor(private readonly dmarcService: DmarcService) {
    super();
  }

  async process(
    job: Job<ProcessDmarcReportPayload | PurgeExpiredDmarcReportsPayload>,
  ): Promise<{ outcome: string; deletedCount?: number }> {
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
    const result = await this.dmarcService.processImport(data.importId);
    this.logger.log(
      `DMARC report job completed importId=${data.importId} outcome=${result.outcome}`,
    );
    if ('permanent' in result && result.permanent) {
      throw new UnrecoverableError('DMARC report is permanently invalid.');
    }
    return { outcome: result.outcome };
  }
}
