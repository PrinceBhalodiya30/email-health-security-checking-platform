/* eslint-disable @typescript-eslint/unbound-method -- jest mock doubles asserted by reference */
import { Queue } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { DnsResolver } from '../../../infrastructure/dns/dns-resolver.interface';
import { StoragePort } from '../../../infrastructure/storage/storage.port';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { DmarcReportParserService } from './dmarc-report-parser.service';
import { DmarcService } from './dmarc.service';

const FILE = {
  originalname: 'report.xml',
  mimetype: 'application/xml',
  size: 12,
  buffer: Buffer.from('<feedback/>'),
};

function build(opts: {
  entitled: boolean;
  recentManual?: number;
  importRow?: Record<string, unknown>;
}) {
  const storage = {
    putObject: jest.fn().mockResolvedValue({ storageKey: 'k', sizeBytes: 12 }),
    deleteObject: jest.fn(),
  } as unknown as StoragePort;
  const prisma = {
    domains: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'dom-1',
        user_id: 'u1',
        name: 'shop.example.com',
      }),
    },
    dmarc_report_imports: {
      count: jest.fn().mockResolvedValue(opts.recentManual ?? 0),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(opts.importRow ?? null),
      create: jest
        .fn()
        .mockResolvedValue({ id: 'imp-1', received_at: new Date() }),
      update: jest.fn().mockResolvedValue({}),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(),
  } as unknown as PrismaService;
  (prisma.$transaction as jest.Mock).mockImplementation(
    (fn: (tx: unknown) => unknown) => fn(prisma),
  );
  const entitlements = {
    getWorkspaceIdForDomain: jest.fn().mockResolvedValue('ws-1'),
    canProcessContinuousDmarc: jest
      .fn()
      .mockResolvedValue({ allowed: opts.entitled }),
  } as unknown as EntitlementsService;
  const config = {
    get: jest.fn(
      (k: string, d: unknown) =>
        (
          ({
            DMARC_INBOUND_WEBHOOK_SECRET: 'x'.repeat(24),
            DMARC_INBOUND_DOMAIN: 'reports.example.test',
            DMARC_MANUAL_UPLOAD_DAILY_LIMIT: 3,
          }) as Record<string, unknown>
        )[k] ?? d,
    ),
  } as unknown as ConfigService;
  const queue = { add: jest.fn().mockResolvedValue({}) } as unknown as Queue;
  const service = new DmarcService(
    prisma,
    {} as DmarcReportParserService,
    queue,
    storage,
    {} as DnsResolver,
    config,
    undefined,
    entitlements,
  );
  return { service, prisma, storage, queue, entitlements };
}

describe('DMARC entitlements', () => {
  it('Free: automatic inbound reports are acknowledged but NOT stored or processed', async () => {
    const { service, prisma, storage, queue } = build({ entitled: false });
    const res = await service.uploadInboundReport(
      'dom-1',
      'x'.repeat(24),
      FILE,
    );
    expect(res).toMatchObject({
      status: 'IGNORED_NOT_ENTITLED',
      importId: null,
    });
    expect(storage.putObject).not.toHaveBeenCalled();
    expect(prisma.dmarc_report_imports.create).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('Protect: automatic inbound reports are accepted and queued', async () => {
    const { service, prisma, queue } = build({ entitled: true });
    const res = await service.uploadInboundReport(
      'dom-1',
      'x'.repeat(24),
      FILE,
    );
    expect(prisma.dmarc_report_imports.create).toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalled();
    expect(res).toMatchObject({ importId: 'imp-1' });
  });

  it('the inbound secret is still verified first (wrong secret never reaches entitlement checks)', async () => {
    const { service, entitlements } = build({ entitled: true });
    await expect(
      service.uploadInboundReport('dom-1', 'wrong-secret-wrong-secret!', FILE),
    ).rejects.toThrow();
    expect(entitlements.getWorkspaceIdForDomain).not.toHaveBeenCalled();
  });

  type Internal = {
    uploadReportInternal: (
      d: string,
      u: string,
      f: typeof FILE,
      s: 'MANUAL_UPLOAD' | 'INBOUND_EMAIL',
    ) => Promise<unknown>;
  };

  it('Free workspaces can still upload reports manually (no entitlement needed)', async () => {
    const { service, prisma, entitlements } = build({
      entitled: false,
      recentManual: 0,
    });
    await (service as unknown as Internal).uploadReportInternal(
      'dom-1',
      'u1',
      FILE,
      'MANUAL_UPLOAD',
    );
    expect(prisma.dmarc_report_imports.create).toHaveBeenCalled();
    expect(entitlements.canProcessContinuousDmarc).not.toHaveBeenCalled();
  });

  it('manual uploads are limited per domain per day (configurable) with 429', async () => {
    const { service, prisma } = build({ entitled: false, recentManual: 3 });
    await expect(
      (service as unknown as Internal).uploadReportInternal(
        'dom-1',
        'u1',
        FILE,
        'MANUAL_UPLOAD',
      ),
    ).rejects.toMatchObject({
      status: 429,
      response: expect.objectContaining({
        code: 'DMARC_UPLOAD_LIMIT',
      }) as unknown,
    });
    expect(prisma.dmarc_report_imports.create).not.toHaveBeenCalled();
  });

  it('a queued inbound import is not processed after the entitlement ends (but the stored report is kept)', async () => {
    const { service, prisma } = build({
      entitled: false,
      importRow: {
        id: 'imp-9',
        domain_id: 'dom-1',
        source: 'INBOUND_EMAIL',
        status: 'QUEUED',
      },
    });
    const res = await service.processImport('imp-9');
    expect(res).toMatchObject({
      outcome: 'SKIPPED_NOT_ENTITLED',
      permanent: true,
    });
    expect(prisma.dmarc_report_imports.update).toHaveBeenCalledWith({
      where: { id: 'imp-9' },
      data: expect.objectContaining({
        status: 'FAILED',
        error_code: 'NOT_ENTITLED',
      }) as unknown,
    });
  });

  it('manually uploaded imports are still processed on Free', async () => {
    const { service, prisma } = build({
      entitled: false,
      importRow: {
        id: 'imp-8',
        domain_id: 'dom-1',
        source: 'MANUAL_UPLOAD',
        status: 'QUEUED',
      },
    });
    // The pipeline itself is out of scope here; it must at least move to PROCESSING (not be refused).
    await service.processImport('imp-8').catch(() => undefined);
    expect(prisma.dmarc_report_imports.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PROCESSING' }) as unknown,
      }),
    );
  });
});
