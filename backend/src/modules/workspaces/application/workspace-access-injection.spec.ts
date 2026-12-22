import 'reflect-metadata';
import { DmarcAccessService } from '../../dmarc/application/dmarc-access.service';
import { DomainVerificationService } from '../../domains/application/domain-verification.service';
import { DomainsService } from '../../domains/application/domains.service';
import { MonitoringService } from '../../monitoring/application/monitoring.service';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { ScanClaimService } from '../../scans/application/scan-claim.service';
import { WorkspaceAccessService } from './workspace-access.service';

/**
 * Every service that enforces workspace membership/roles must receive
 * WorkspaceAccessService through DI as a REQUIRED dependency. With @Optional()
 * a module that forgot to import WorkspacesModule would boot and silently fall
 * back to owner-only (or, for share links/alert scope, no) workspace checks.
 */
describe('WorkspaceAccessService is a required dependency', () => {
  const services: Array<[string, new (...args: never[]) => unknown]> = [
    ['DmarcAccessService', DmarcAccessService],
    ['DomainVerificationService', DomainVerificationService],
    ['DomainsService', DomainsService],
    ['MonitoringService', MonitoringService],
    ['NotificationsService', NotificationsService],
    ['ScanClaimService', ScanClaimService],
    // ShareLinkService has no workspace check of its own: it delegates to
    // ScanClaimService.getAuthenticatedScanReport(..., 'operate'), covered above.
  ];

  it.each(services)('%s injects it without @Optional()', (_name, target) => {
    const types = (Reflect.getMetadata('design:paramtypes', target) ??
      []) as unknown[];
    const optional = (Reflect.getMetadata('optional:paramtypes', target) ??
      []) as number[];
    const index = types.indexOf(WorkspaceAccessService);
    expect(index).toBeGreaterThanOrEqual(0);
    expect(optional).not.toContain(index);
  });
});
