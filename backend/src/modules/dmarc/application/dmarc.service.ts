import { Injectable } from '@nestjs/common';
import {
  DMARC_ALERT_MAX_REPORT_AGE_DAYS,
  DMARC_DELIVERY_FAILURE_MIN_MESSAGES,
  DMARC_READINESS_MIN_COVERAGE_DAYS,
  DMARC_READINESS_MIN_MESSAGES_DEFAULT,
  DMARC_READINESS_RECENT_DAYS,
  DMARC_SENDER_FAILING_MIN_MESSAGES,
  DMARC_SENDER_FAILING_MIN_RATIO,
  DMARC_SPOOFING_MIN_FAILING_MESSAGES,
} from '../domain/dmarc.constants';
import type { UploadedReportFile } from '../domain/dmarc-upload';
import { DmarcAnalyticsService } from './dmarc-analytics.service';
import { DmarcImportProcessingService } from './dmarc-import-processing.service';
import {
  DmarcIngestService,
  PostmarkInboundPayload,
} from './dmarc-ingest.service';
import { DmarcReadinessService } from './dmarc-readiness.service';
import { DmarcReprocessService } from './dmarc-reprocess.service';
import { DmarcSendersService } from './dmarc-senders.service';
import { DmarcSetupService } from './dmarc-setup.service';

// Re-exported so existing importers (controller, admin, specs) keep working.
export type { PostmarkInboundPayload, UploadedReportFile };
export {
  DMARC_ALERT_MAX_REPORT_AGE_DAYS,
  DMARC_DELIVERY_FAILURE_MIN_MESSAGES,
  DMARC_READINESS_MIN_COVERAGE_DAYS,
  DMARC_READINESS_MIN_MESSAGES_DEFAULT,
  DMARC_READINESS_RECENT_DAYS,
  DMARC_SENDER_FAILING_MIN_MESSAGES,
  DMARC_SENDER_FAILING_MIN_RATIO,
  DMARC_SPOOFING_MIN_FAILING_MESSAGES,
};

/**
 * Facade over the focused DMARC services. It exists so the controller, the
 * worker processor and the admin module keep one stable entry point; it holds no
 * logic of its own. New code should depend on the specific service it needs.
 */
@Injectable()
export class DmarcService {
  constructor(
    private readonly ingest: DmarcIngestService,
    private readonly processing: DmarcImportProcessingService,
    private readonly reprocess: DmarcReprocessService,
    private readonly senders: DmarcSendersService,
    private readonly readiness: DmarcReadinessService,
    private readonly analytics: DmarcAnalyticsService,
    private readonly setup: DmarcSetupService,
  ) {}

  // --- setup -------------------------------------------------------------

  getReportingAddress(domainId: string, userId: string, requireWrite = false) {
    return this.setup.getReportingAddress(domainId, userId, requireWrite);
  }

  getLiveStatus(domainId: string, userId: string) {
    return this.setup.getLiveStatus(domainId, userId);
  }

  getSetupHelper(domainId: string, userId: string, providerOverride?: string) {
    return this.setup.getSetupHelper(domainId, userId, providerOverride);
  }

  // --- ingest ------------------------------------------------------------

  uploadReport(domainId: string, userId: string, file: UploadedReportFile) {
    return this.ingest.uploadReport(domainId, userId, file);
  }

  uploadInboundReport(
    domainId: string,
    secret: string,
    file: UploadedReportFile,
  ) {
    return this.ingest.uploadInboundReport(domainId, secret, file);
  }

  uploadInboundEmail(
    secret: string,
    recipient: string,
    file: UploadedReportFile,
  ) {
    return this.ingest.uploadInboundEmail(secret, recipient, file);
  }

  uploadPostmarkInbound(secret: string, payload: PostmarkInboundPayload) {
    return this.ingest.uploadPostmarkInbound(secret, payload);
  }

  // --- import lifecycle (worker / admin) ---------------------------------

  retryFailedImport(importId: string) {
    return this.processing.retryFailedImport(importId);
  }

  recoverStuckImports(input: {
    batchSize: number;
    minAgeMinutes: number;
    maxAgeHours: number;
  }) {
    return this.processing.recoverStuckImports(input);
  }

  processImport(importId: string, options: { finalAttempt?: boolean } = {}) {
    return this.processing.processImport(importId, options);
  }

  purgeExpiredImports(batchSize = 500) {
    return this.processing.purgeExpiredImports(batchSize);
  }

  listImports(domainId: string, userId: string) {
    return this.processing.listImports(domainId, userId);
  }

  listReports(domainId: string, userId: string) {
    return this.processing.listReports(domainId, userId);
  }

  requestReprocess(domainId?: string) {
    return this.reprocess.requestReprocess(domainId);
  }

  reprocessDomain(input: {
    domainId: string;
    requestedBefore: Date;
    batchNumber: number;
  }) {
    return this.reprocess.reprocessDomain(input);
  }

  // --- senders, readiness, analytics -------------------------------------

  listSenders(domainId: string, userId: string) {
    return this.senders.listSenders(domainId, userId);
  }

  updateSenderDecision(
    domainId: string,
    senderId: string,
    userId: string,
    status: 'APPROVED' | 'BLOCKED' | 'IGNORED' | 'UNREVIEWED',
    reason?: string,
  ) {
    return this.senders.updateSenderDecision(
      domainId,
      senderId,
      userId,
      status,
      reason,
    );
  }

  getReadiness(domainId: string, userId: string) {
    return this.readiness.getReadiness(domainId, userId);
  }

  getStats(domainId: string, userId: string, days?: number) {
    return this.analytics.getStats(domainId, userId, days);
  }

  getTimeSeries(domainId: string, userId: string, days?: number) {
    return this.analytics.getTimeSeries(domainId, userId, days);
  }

  getAnalytics(domainId: string, userId: string, days?: number) {
    return this.analytics.getAnalytics(domainId, userId, days);
  }
}
