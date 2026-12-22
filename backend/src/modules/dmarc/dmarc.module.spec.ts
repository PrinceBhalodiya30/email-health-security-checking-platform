import 'reflect-metadata';
import { getQueueToken } from '@nestjs/bullmq';
import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { DNS_RESOLVER } from '../../infrastructure/dns/dns-resolver.interface';
import { DMARC_REPORTS_QUEUE } from '../../infrastructure/queue/queue.constants';
import { STORAGE_PORT } from '../../infrastructure/storage/storage.port';
import { EntitlementsService } from '../billing/application/entitlements.service';
import { WorkspaceAlertsService } from '../notifications/application/workspace-alerts.service';
import { WorkspaceAccessService } from '../workspaces/application/workspace-access.service';
import { DmarcService } from './application/dmarc.service';
import { DmarcAccessService } from './application/dmarc-access.service';
import { DmarcImportProcessingService } from './application/dmarc-import-processing.service';
import { DmarcReprocessService } from './application/dmarc-reprocess.service';
import { DmarcModule } from './dmarc.module';

/**
 * The unit specs build the services by hand over doubles, so they cannot catch
 * a provider that is missing from DmarcModule or a constructor dependency Nest
 * cannot resolve. This compiles the module's REAL provider list with only the
 * externally supplied dependencies stubbed.
 */
describe('DmarcModule dependency injection', () => {
  const stub = (
    provide: string | symbol | (abstract new (...args: never[]) => object),
  ) => ({ provide, useValue: {} }) as Provider;

  async function compile() {
    const providers =
      (Reflect.getMetadata('providers', DmarcModule) as Provider[]) ?? [];
    return Test.createTestingModule({
      providers: [
        ...providers,
        stub(PrismaService),
        stub(getQueueToken(DMARC_REPORTS_QUEUE)),
        stub(STORAGE_PORT),
        stub(DNS_RESOLVER),
        stub(WorkspaceAccessService),
        stub(EntitlementsService),
        stub(WorkspaceAlertsService),
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();
  }

  it('resolves every DMARC provider, including the facade', async () => {
    const moduleRef = await compile();
    expect(moduleRef.get(DmarcService)).toBeInstanceOf(DmarcService);
    expect(moduleRef.get(DmarcImportProcessingService)).toBeDefined();
    expect(moduleRef.get(DmarcReprocessService)).toBeDefined();
  });

  it('fails at boot when WorkspaceAccessService is not provided (no silent owner-only fallback)', async () => {
    const providers =
      (Reflect.getMetadata('providers', DmarcModule) as Provider[]) ?? [];
    await expect(
      Test.createTestingModule({
        providers: [
          ...providers,
          stub(PrismaService),
          stub(getQueueToken(DMARC_REPORTS_QUEUE)),
          stub(STORAGE_PORT),
          stub(DNS_RESOLVER),
          stub(EntitlementsService),
          stub(WorkspaceAlertsService),
        ],
      }).compile(),
    ).rejects.toThrow(/WorkspaceAccessService/);
  });

  it('keeps the entitlement and workspace checks in one place', async () => {
    const moduleRef = await compile();
    expect(moduleRef.get(DmarcAccessService)).toBeInstanceOf(
      DmarcAccessService,
    );
  });
});
