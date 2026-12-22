import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { DnsResolver } from '../../../infrastructure/dns/dns-resolver.interface';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StoragePort } from '../../../infrastructure/storage/storage.port';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { WorkspaceAlertsService } from '../../notifications/application/workspace-alerts.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { DmarcAnalyticsRepository } from '../infrastructure/dmarc-analytics.repository';
import { DmarcDomainRepository } from '../infrastructure/dmarc-domain.repository';
import { DmarcImportRepository } from '../infrastructure/dmarc-import.repository';
import { DmarcReadinessRepository } from '../infrastructure/dmarc-readiness.repository';
import { DmarcReportRepository } from '../infrastructure/dmarc-report.repository';
import { DmarcReportingAddressRepository } from '../infrastructure/dmarc-reporting-address.repository';
import { DmarcSenderRepository } from '../infrastructure/dmarc-sender.repository';
import { DmarcAccessService } from './dmarc-access.service';
import { DmarcAlertsService } from './dmarc-alerts.service';
import { DmarcAnalyticsService } from './dmarc-analytics.service';
import { DmarcImportProcessingService } from './dmarc-import-processing.service';
import { DmarcIngestService } from './dmarc-ingest.service';
import { DmarcJobQueueService } from './dmarc-job-queue.service';
import { DmarcReadinessService } from './dmarc-readiness.service';
import { DmarcReportLoaderService } from './dmarc-report-loader.service';
import { DmarcReportParserService } from './dmarc-report-parser.service';
import { DmarcReprocessService } from './dmarc-reprocess.service';
import { DmarcSendersService } from './dmarc-senders.service';
import { DmarcSettings } from './dmarc-settings';
import { DmarcSetupService } from './dmarc-setup.service';
import { DmarcService } from './dmarc.service';

export interface DmarcServiceDeps {
  prisma: PrismaService;
  parser: DmarcReportParserService;
  queue: Queue;
  storage: StoragePort;
  dns: DnsResolver;
  config?: ConfigService;
  workspaceAccess?: WorkspaceAccessService;
  entitlements?: EntitlementsService;
  workspaceAlerts?: WorkspaceAlertsService;
}

/**
 * Wires the whole DMARC service graph by hand over one set of dependencies.
 * Production uses Nest DI (see DmarcModule); this exists so unit tests can
 * build the real services over doubles and reach an individual service.
 */
export function createDmarcServices(deps: DmarcServiceDeps) {
  const domains = new DmarcDomainRepository(deps.prisma);
  const imports = new DmarcImportRepository(deps.prisma);
  const reports = new DmarcReportRepository(deps.prisma);
  const senderRepo = new DmarcSenderRepository(deps.prisma);
  const readinessRepo = new DmarcReadinessRepository(deps.prisma);
  const analyticsRepo = new DmarcAnalyticsRepository(deps.prisma);
  const addresses = new DmarcReportingAddressRepository(deps.prisma);

  const settings = new DmarcSettings(deps.config);
  const access = new DmarcAccessService(
    domains,
    deps.workspaceAccess,
    deps.entitlements,
  );
  const jobQueue = new DmarcJobQueueService(deps.queue);
  const loader = new DmarcReportLoaderService(
    deps.parser,
    deps.storage,
    deps.dns,
  );
  const alerts = new DmarcAlertsService(
    domains,
    reports,
    senderRepo,
    access,
    deps.workspaceAlerts,
  );
  const readiness = new DmarcReadinessService(
    domains,
    reports,
    senderRepo,
    readinessRepo,
    access,
    alerts,
    settings,
    deps.dns,
  );
  const senders = new DmarcSendersService(
    reports,
    senderRepo,
    access,
    readiness,
  );
  const analytics = new DmarcAnalyticsService(
    analyticsRepo,
    senderRepo,
    access,
  );
  const setup = new DmarcSetupService(
    domains,
    imports,
    addresses,
    access,
    settings,
    deps.dns,
  );
  const ingest = new DmarcIngestService(
    domains,
    imports,
    addresses,
    access,
    settings,
    jobQueue,
    deps.storage,
  );
  const processing = new DmarcImportProcessingService(
    domains,
    imports,
    reports,
    access,
    loader,
    senders,
    readiness,
    alerts,
    jobQueue,
    deps.storage,
  );
  const reprocess = new DmarcReprocessService(
    domains,
    imports,
    reports,
    senderRepo,
    loader,
    senders,
    readiness,
    jobQueue,
    settings,
  );
  const service = new DmarcService(
    ingest,
    processing,
    reprocess,
    senders,
    readiness,
    analytics,
    setup,
  );
  return {
    service,
    ingest,
    processing,
    reprocess,
    senders,
    readiness,
    analytics,
    setup,
    alerts,
    access,
  };
}
