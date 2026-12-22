import 'reflect-metadata';
import { EntitlementsService } from '../modules/billing/application/entitlements.service';
import { DmarcAccessService } from '../modules/dmarc/application/dmarc-access.service';
import { DomainVerificationService } from '../modules/domains/application/domain-verification.service';
import { DomainsService } from '../modules/domains/application/domains.service';
import { LookalikeMonitorService } from '../modules/monitoring/application/lookalike-monitor.service';
import { MonitoringService } from '../modules/monitoring/application/monitoring.service';
import { NotificationsService } from '../modules/notifications/application/notifications.service';
import { ScanClaimService } from '../modules/scans/application/scan-claim.service';
import { WorkspaceAccessService } from '../modules/workspaces/application/workspace-access.service';

/**
 * Audit P2-7: the `?` on these constructor parameters is a TypeScript-only
 * convenience for unit tests. At runtime Nest must treat them as REQUIRED so a
 * mis-wired module fails at boot instead of silently skipping Protect gates.
 * This pins that: none of them may carry @Optional().
 */
describe('Protect gate dependencies are required at runtime', () => {
  const classes = [
    DmarcAccessService,
    DomainVerificationService,
    DomainsService,
    LookalikeMonitorService,
    MonitoringService,
    NotificationsService,
    ScanClaimService,
  ];

  it.each(classes.map((c) => [c.name, c] as const))(
    '%s does not mark entitlements/workspaceAccess @Optional()',
    (_name, cls) => {
      const types = (Reflect.getMetadata('design:paramtypes', cls) ??
        []) as unknown[];
      const optional = (Reflect.getMetadata('optional:paramtypes', cls) ??
        []) as number[];
      types.forEach((type, index) => {
        if (type === EntitlementsService || type === WorkspaceAccessService) {
          expect(optional).not.toContain(index);
        }
      });
    },
  );
});
