import { createDmarcServices } from './dmarc-services.factory';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { DMARC_REPORT_JOBS } from '../../../infrastructure/queue/queue.constants';
import { StoragePort } from '../../../infrastructure/storage/storage.port';
import { DmarcReportParserService } from './dmarc-report-parser.service';

const XML = (
  reportId: string,
  headerFrom = 'seller.example',
) => `<?xml version="1.0"?>
<feedback>
  <report_metadata><org_name>Agg</org_name><report_id>${reportId}</report_id>
    <date_range><begin>1760000000</begin><end>1760086400</end></date_range></report_metadata>
  <policy_published><domain>${headerFrom}</domain><p>none</p></policy_published>
  <record>
    <row><source_ip>192.0.2.10</source_ip><count>5</count>
      <policy_evaluated><disposition>none</disposition><dkim>fail</dkim><spf>fail</spf></policy_evaluated></row>
    <identifiers><header_from>${headerFrom}</header_from><envelope_from>bounce.klaviyo.com</envelope_from></identifiers>
    <auth_results><spf><domain>bounce.klaviyo.com</domain><result>fail</result></spf></auth_results>
  </record>
</feedback>`;

function setup(
  opts: { files?: Record<string, Buffer | null>; batch?: number } = {},
) {
  const imports = [
    { id: 'i1', original_name: 'a.xml', storage_key: 'k1' },
    { id: 'i2', original_name: 'b.xml', storage_key: 'k2' },
  ];
  const prisma = {
    domains: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: 'd1', name: 'seller.example' }),
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'd1', name: 'seller.example' }),
    },
    dmarc_report_imports: {
      groupBy: jest
        .fn()
        .mockResolvedValue([{ domain_id: 'd1' }, { domain_id: 'd2' }]),
      findMany: jest.fn().mockResolvedValue(imports),
      update: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(0),
    },
    dmarc_reports: {
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({ id: 'rep-new' }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    dmarc_report_records: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    dmarc_senders: {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      upsert: jest.fn().mockResolvedValue({}),
    },
    dmarc_sender_decisions: { count: jest.fn().mockResolvedValue(0) },
    dmarc_readiness_snapshots: { create: jest.fn().mockResolvedValue({}) },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(prisma),
    ),
  } as unknown as PrismaService;
  const files = opts.files ?? {
    k1: Buffer.from(XML('r1')),
    k2: Buffer.from(XML('r2')),
  };
  const storage = {
    getObject: jest.fn((key: string) => {
      const value = files[key];
      if (value === undefined) return Promise.reject(new Error('storage down'));
      return Promise.resolve(value);
    }),
  } as unknown as StoragePort;
  const queue = {
    add: jest.fn().mockResolvedValue({}),
    getJobs: jest.fn().mockResolvedValue([]),
  } as unknown as Queue;
  const dns = {
    resolveTxt: jest
      .fn()
      .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'x')),
    resolvePtr: jest.fn().mockResolvedValue([]),
  } as unknown as DnsResolver;
  const config = {
    get: jest.fn((k: string, d: unknown) =>
      k === 'DMARC_REPROCESS_BATCH_SIZE' && opts.batch ? opts.batch : d,
    ),
  } as unknown as ConfigService;
  const services = createDmarcServices({
    prisma: prisma,
    parser: new DmarcReportParserService(),
    queue: queue,
    storage: storage,
    dns: dns,
    config: config,
  });
  const service = services.service;
  const p = prisma as unknown as Record<string, Record<string, jest.Mock>>;
  return { service, p, queue: queue as unknown as Record<string, jest.Mock> };
}

const run = { domainId: 'd1', requestedBefore: new Date(), batchNumber: 0 };

describe('DmarcService.requestReprocess', () => {
  it('enqueues one job per domain with processed reports', async () => {
    const { service, queue } = setup();
    expect(await service.requestReprocess()).toEqual({
      domains: 2,
      enqueued: 2,
      alreadyQueued: 0,
    });
    expect(queue.add).toHaveBeenCalledWith(
      DMARC_REPORT_JOBS.REPROCESS_DOMAIN,
      expect.objectContaining({ domainId: 'd1', batchNumber: 0 }),
      expect.objectContaining({ attempts: 1 }),
    );
  });

  it('skips domains that already have a reprocess job waiting or running', async () => {
    const { service, queue } = setup();
    queue.getJobs.mockResolvedValue([
      { name: DMARC_REPORT_JOBS.REPROCESS_DOMAIN, data: { domainId: 'd1' } },
    ]);
    expect(await service.requestReprocess()).toEqual({
      domains: 2,
      enqueued: 1,
      alreadyQueued: 1,
    });
  });

  it('can be limited to one domain', async () => {
    const { service, p } = setup();
    await service.requestReprocess('d1');
    expect(p.dmarc_report_imports.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'PROCESSED', domain_id: 'd1' },
      }),
    );
  });
});

describe('DmarcService.reprocessDomain', () => {
  it('replaces each report atomically and rebuilds senders once', async () => {
    const { service, p } = setup();
    const res = await service.reprocessDomain(run);
    expect(res).toMatchObject({
      outcome: 'REPROCESSED',
      reprocessed: 2,
      failedKept: 0,
      remaining: 0,
    });
    expect(p.dmarc_reports.deleteMany).toHaveBeenCalledWith({
      where: { import_id: 'i1' },
    });
    expect(p.$transaction).toHaveBeenCalledTimes(3); // 2 report swaps + 1 aggregation
    expect(p.dmarc_readiness_snapshots.create).toHaveBeenCalledTimes(1);
    expect(p.dmarc_report_imports.update).toHaveBeenCalledTimes(2);
  });

  it('re-identifies with the current rules: an unauthenticated envelope no longer names a provider', async () => {
    const { service, p } = setup();
    await service.reprocessDomain(run);
    const rows = (
      p.dmarc_report_records.createMany.mock.calls[0] as [
        { data: Array<{ provider_hint: string | null }> },
      ]
    )[0].data;
    expect(rows[0].provider_hint).toBeNull();
  });

  it('keeps existing data when a stored report is now invalid', async () => {
    const { service, p } = setup({
      files: { k1: Buffer.from('<not-a-report/>'), k2: Buffer.from(XML('r2')) },
    });
    const res = await service.reprocessDomain(run);
    expect(res).toMatchObject({ reprocessed: 1, failedKept: 1 });
    expect(p.dmarc_reports.deleteMany).toHaveBeenCalledTimes(1); // only i2 replaced
    expect(p.dmarc_report_imports.update).toHaveBeenCalledTimes(2); // both stamped so the run terminates
  });

  it('keeps data for a report whose domain does not match', async () => {
    const { service, p } = setup({
      files: {
        k1: Buffer.from(XML('r1', 'other.example')),
        k2: Buffer.from(XML('r2')),
      },
    });
    const res = await service.reprocessDomain(run);
    expect(res.failedKept).toBe(1);
    expect(p.dmarc_reports.deleteMany).toHaveBeenCalledTimes(1);
  });

  it('leaves a report untouched on a transient storage error so a later run retries it', async () => {
    const { service, p } = setup({ files: { k2: Buffer.from(XML('r2')) } }); // k1 -> storage down
    const res = await service.reprocessDomain(run);
    expect(res).toMatchObject({ reprocessed: 1, transientErrors: 1 });
    expect(p.dmarc_report_imports.update).toHaveBeenCalledTimes(1);
    expect(p.dmarc_report_imports.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'i2' } }),
    );
  });

  it('chains the next batch only when progress was made and reports remain', async () => {
    const { service, p, queue } = setup();
    p.dmarc_report_imports.count.mockResolvedValue(40);
    const res = await service.reprocessDomain(run);
    expect(res.remaining).toBe(40);
    expect(queue.add).toHaveBeenCalledWith(
      DMARC_REPORT_JOBS.REPROCESS_DOMAIN,
      expect.objectContaining({
        domainId: 'd1',
        batchNumber: 1,
        requestedBefore: run.requestedBefore.toISOString(),
      }),
      expect.any(Object),
    );
  });

  it('does not chain when nothing could be processed (no infinite loop)', async () => {
    const { service, p, queue } = setup({ files: {} });
    p.dmarc_report_imports.count.mockResolvedValue(2);
    await service.reprocessDomain(run);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('reports sender decisions that were dropped because their sender key disappeared', async () => {
    const { service, p } = setup();
    p.dmarc_sender_decisions.count
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(1);
    const res = await service.reprocessDomain(run);
    expect(res.droppedDecisions).toBe(2);
  });

  it('handles a deleted domain and an empty backlog', async () => {
    const a = setup();
    a.p.domains.findFirst.mockResolvedValue(null);
    expect((await a.service.reprocessDomain(run)).outcome).toBe('NO_DOMAIN');
    const b = setup();
    b.p.dmarc_report_imports.findMany.mockResolvedValue([]);
    expect((await b.service.reprocessDomain(run)).outcome).toBe(
      'NOTHING_TO_DO',
    );
  });
});
