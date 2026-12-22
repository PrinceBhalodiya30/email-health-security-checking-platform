import { createDmarcServices } from './dmarc-services.factory';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { Prisma } from '@prisma/client';
import { gzipSync } from 'node:zlib';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StoragePort } from '../../../infrastructure/storage/storage.port';
import { DmarcReportParserService } from './dmarc-report-parser.service';

/** Jest asymmetric matchers are typed `any`; keep them `unknown` when nested. */
const asMatcher = (matcher: unknown): unknown => matcher;
/** View the mocked Prisma client as plain jest mocks (avoids unbound-method on assertions). */
const mp = (client: PrismaService) =>
  client as unknown as Record<string, Record<string, jest.Mock>>;

function makeMocks() {
  const prisma = {
    domains: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: 'dom-1', name: 'seller.example' }),
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'dom-1', name: 'seller.example' }),
    },
    scans: { findFirst: jest.fn().mockResolvedValue(null) },
    dmarc_reporting_addresses: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest.fn(),
    },
    dmarc_report_imports: {
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest
        .fn()
        .mockResolvedValue({ id: 'imp-1', received_at: new Date() }),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
    dmarc_reports: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: 'rep-1' }),
    },
    dmarc_report_records: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    dmarc_senders: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      upsert: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    dmarc_sender_decisions: {
      upsert: jest.fn().mockResolvedValue({}),
    },
    dmarc_readiness_snapshots: {
      create: jest.fn().mockResolvedValue({}),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(prisma),
    ),
  } as unknown as PrismaService;

  const queue = {
    add: jest.fn().mockResolvedValue({ id: 'job-1' }),
    getJob: jest.fn().mockResolvedValue(null),
  } as unknown as Queue;

  const storage = {
    putObject: jest
      .fn()
      .mockResolvedValue({ storageKey: 'k1', sizeBytes: 100 }),
    getObject: jest.fn(),
    deleteObject: jest.fn().mockResolvedValue(undefined),
  } as unknown as StoragePort;

  const dns = {
    resolveTxt: jest
      .fn()
      .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'missing')),
    resolvePtr: jest.fn().mockResolvedValue(['mail.klaviyo.com']),
  } as unknown as DnsResolver;

  const config = {
    get: jest.fn((_k: string, fallback: unknown) => fallback),
  } as unknown as ConfigService;

  const parser = new DmarcReportParserService();
  // Reporting-address generation is Protect-only; these tests exercise an entitled workspace.
  const entitlements = {
    getWorkspaceIdForDomain: jest.fn().mockResolvedValue('ws-1'),
    canProcessContinuousDmarc: jest.fn().mockResolvedValue({ allowed: true }),
  } as unknown as EntitlementsService;
  const services = createDmarcServices({
    prisma: prisma,
    parser: parser,
    queue: queue,
    storage: storage,
    dns: dns,
    config: config,
    entitlements: entitlements,
  });
  const service = services.service;

  return { service, services, prisma, queue, storage, dns, config };
}

function rec(
  providerHint: string | null,
  sourceIp: string,
  count: number,
  pass: boolean,
) {
  return {
    provider_hint: providerHint,
    source_ip: sourceIp,
    message_count: count,
    dmarc_pass: pass,
    // A named provider that fails DMARC authenticated but did not align.
    spf_result: pass || providerHint ? 'PASS' : 'FAIL',
    dkim_result: pass ? 'PASS' : 'FAIL',
    spf_domain: null,
    dkim_domains: [],
  };
}

describe('DmarcService', () => {
  it('returns inboundConfigured=false when DMARC_INBOUND_DOMAIN is unset', async () => {
    const { service } = makeMocks();
    const res = await service.getReportingAddress('dom-1', 'user-1');
    expect(res.inboundConfigured).toBe(false);
    expect(res.reportingAddress).toBeNull();
  });

  it('rejects unsupported file formats and empty files at upload time', async () => {
    const { service } = makeMocks();
    await expect(
      service.uploadReport('dom-1', 'user-1', {
        originalname: 'notes.txt',
        mimetype: 'text/plain',
        size: 12,
        buffer: Buffer.from('hello world!'),
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.uploadReport('dom-1', 'user-1', {
        originalname: 'empty.xml',
        mimetype: 'application/xml',
        size: 0,
        buffer: Buffer.alloc(0),
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('marks cross-format duplicate reports as DUPLICATE instead of FAILED', async () => {
    const { service, prisma, storage } = makeMocks();
    const xml = `<feedback>
      <report_metadata><org_name>Agg</org_name><report_id>r1</report_id><date_range><begin>1760000000</begin><end>1760086400</end></date_range></report_metadata>
      <policy_published><domain>seller.example</domain><p>none</p></policy_published>
      <record><row><source_ip>198.51.100.10</source_ip><count>5</count><policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>pass</spf></policy_evaluated></row><identifiers><header_from>seller.example</header_from></identifiers><auth_results><dkim><domain>seller.example</domain><result>pass</result></dkim></auth_results></record>
    </feedback>`;

    (prisma.dmarc_report_imports.findUnique as jest.Mock).mockResolvedValue({
      id: 'imp-2',
      domain_id: 'dom-1',
      original_name: 'r1.xml.gz',
      storage_key: 'k2',
      status: 'QUEUED',
    });
    (storage.getObject as jest.Mock).mockResolvedValue(
      gzipSync(Buffer.from(xml)),
    );
    (prisma.dmarc_reports.findFirst as jest.Mock).mockResolvedValue({
      id: 'rep-existing',
      import_id: 'imp-1',
    });

    const outcome = await service.processImport('imp-2');
    expect(outcome).toEqual({ outcome: 'DUPLICATE' });
    // The lookup must never match the import being processed (BE-06).
    expect(mp(prisma).dmarc_reports.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          import_id: { not: 'imp-2' },
        }) as unknown,
      }),
    );
    expect(mp(prisma).dmarc_report_imports.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: asMatcher(
          expect.objectContaining({
            status: 'DUPLICATE',
            duplicate_of_id: 'imp-1',
          }),
        ),
      }),
    );
  });

  it('rejects reports containing records for a different domain', async () => {
    const { service, prisma, storage } = makeMocks();
    const xml = `<feedback>
      <report_metadata><org_name>Agg</org_name><report_id>r2</report_id><date_range><begin>1760000000</begin><end>1760086400</end></date_range></report_metadata>
      <policy_published><domain>other.example</domain><p>none</p></policy_published>
      <record><row><source_ip>198.51.100.10</source_ip><count>5</count><policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>pass</spf></policy_evaluated></row><identifiers><header_from>other.example</header_from></identifiers><auth_results><dkim><domain>other.example</domain><result>pass</result></dkim></auth_results></record>
    </feedback>`;

    (prisma.dmarc_report_imports.findUnique as jest.Mock).mockResolvedValue({
      id: 'imp-3',
      domain_id: 'dom-1',
      original_name: 'other.xml',
      storage_key: 'k3',
      status: 'QUEUED',
    });
    (storage.getObject as jest.Mock).mockResolvedValue(
      gzipSync(Buffer.from(xml)),
    );

    const outcome = await service.processImport('imp-3');
    expect(outcome).toEqual({ outcome: 'FAILED', permanent: true });
  });

  describe('processImport retries (BE-06)', () => {
    const xml = `<feedback>
      <report_metadata><org_name>Agg</org_name><report_id>r1</report_id><date_range><begin>1760000000</begin><end>1760086400</end></date_range></report_metadata>
      <policy_published><domain>seller.example</domain><p>none</p></policy_published>
      <record><row><source_ip>198.51.100.10</source_ip><count>5</count><policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>pass</spf></policy_evaluated></row><identifiers><header_from>seller.example</header_from></identifiers><auth_results><dkim><domain>seller.example</domain><result>pass</result></dkim></auth_results></record>
    </feedback>`;

    function setup() {
      const m = makeMocks();
      (m.prisma.dmarc_report_imports.findUnique as jest.Mock).mockResolvedValue(
        {
          id: 'imp-r',
          domain_id: 'dom-1',
          original_name: 'r.xml',
          storage_key: 'kr',
          status: 'QUEUED',
        },
      );
      return m;
    }
    const lastStatus = (prisma: ReturnType<typeof makeMocks>['prisma']) => {
      const calls = mp(prisma).dmarc_report_imports.update.mock.calls as Array<
        [{ data: Record<string, unknown> }]
      >;
      return calls[calls.length - 1][0].data;
    };

    it('returns the import to QUEUED, not FAILED, on a transient error with retries left', async () => {
      const { service, prisma, storage } = setup();
      (storage.getObject as jest.Mock).mockRejectedValue(new Error('S3 down'));

      await expect(
        service.processImport('imp-r', { finalAttempt: false }),
      ).rejects.toThrow('S3 down');

      expect(lastStatus(prisma)).toEqual({
        status: 'QUEUED',
        processing_started_at: null,
      });
    });

    it('marks the import FAILED on the final attempt', async () => {
      const { service, prisma, storage } = setup();
      (storage.getObject as jest.Mock).mockRejectedValue(new Error('S3 down'));

      await expect(
        service.processImport('imp-r', { finalAttempt: true }),
      ).rejects.toThrow('S3 down');

      expect(lastStatus(prisma)).toMatchObject({
        status: 'FAILED',
        error_code: 'PROCESSING_FAILED',
      });
    });

    it('resumes without re-persisting or self-marking DUPLICATE when this import already has its report', async () => {
      const { service, prisma, storage } = setup();
      (storage.getObject as jest.Mock).mockResolvedValue(Buffer.from(xml));
      (prisma.dmarc_reports.findUnique as jest.Mock).mockResolvedValue({
        id: 'rep-own',
      });

      const res = await service.processImport('imp-r', { finalAttempt: true });

      expect(res).toEqual({ outcome: 'PROCESSED' });
      expect(mp(prisma).dmarc_reports.findFirst).not.toHaveBeenCalled();
      expect(mp(prisma).dmarc_reports.create).not.toHaveBeenCalled();
      expect(lastStatus(prisma)).toMatchObject({ status: 'PROCESSED' });
    });
  });

  it('rejects reports whose published policy domain differs from the managed domain', async () => {
    const { service, prisma, storage } = makeMocks();
    const xml = `<feedback>
      <report_metadata><org_name>Agg</org_name><report_id>r-policy-mismatch</report_id><date_range><begin>1760000000</begin><end>1760086400</end></date_range></report_metadata>
      <policy_published><domain>other.example</domain><p>none</p></policy_published>
      <record><row><source_ip>198.51.100.10</source_ip><count>5</count><policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>pass</spf></policy_evaluated></row><identifiers><header_from>seller.example</header_from></identifiers><auth_results><dkim><domain>seller.example</domain><result>pass</result></dkim></auth_results></record>
    </feedback>`;

    (prisma.dmarc_report_imports.findUnique as jest.Mock).mockResolvedValue({
      id: 'imp-policy-mismatch',
      domain_id: 'dom-1',
      original_name: 'mismatch.xml',
      storage_key: 'k-mismatch',
      status: 'QUEUED',
    });
    (storage.getObject as jest.Mock).mockResolvedValue(Buffer.from(xml));

    const outcome = await service.processImport('imp-policy-mismatch');
    expect(outcome).toEqual({ outcome: 'FAILED', permanent: true });
    expect(mp(prisma).dmarc_reports.create).not.toHaveBeenCalled();
  });

  it('enforces domain ownership on sender decisions', async () => {
    const { service, prisma } = makeMocks();
    (prisma.domains.findFirst as jest.Mock).mockResolvedValue(null);
    await expect(
      service.updateSenderDecision('dom-other', 'snd-1', 'user-1', 'APPROVED'),
    ).rejects.toThrow(NotFoundException);
  });

  it('requires 7 distinct UTC days of data, excludes BLOCKED spoofers from blocking, and flags IGNORED unauthenticated senders', async () => {
    const { service, prisma } = makeMocks();
    // Two 1-hour reports 8 days apart = only 2 distinct UTC days -> INSUFFICIENT_DATA
    (prisma.dmarc_reports.findMany as jest.Mock).mockResolvedValue([
      {
        begin_date: new Date('2026-12-01T00:00:00Z'),
        end_date: new Date('2026-12-01T23:59:59Z'),
      },
      {
        begin_date: new Date('2026-12-09T00:00:00Z'),
        end_date: new Date('2026-12-09T23:59:59Z'),
      },
    ]);
    (prisma.dmarc_senders.findMany as jest.Mock).mockResolvedValue([
      {
        id: 's1',
        provider_key: 'provider:klaviyo',
        provider_name: 'Klaviyo',
        classification: 'IDENTIFIED',
        total_messages: 100,
        passing_messages: 100,
        failing_messages: 0,
        dmarc_pass_count: 100,
        dmarc_sender_decisions: { status: 'APPROVED' },
      },
    ]);

    const shortCoverage = await service.getReadiness('dom-1', 'user-1');
    expect(shortCoverage.status).toBe('INSUFFICIENT_DATA');
    expect(shortCoverage.coverageDays).toBe(2);
    // GET readiness must NOT create a snapshot
    expect(mp(prisma).dmarc_readiness_snapshots.create).not.toHaveBeenCalled();

    // Now 7+ distinct days, with an APPROVED passing sender and a BLOCKED spoofer
    (prisma.dmarc_reports.findMany as jest.Mock).mockResolvedValue([
      {
        begin_date: new Date('2026-12-01T00:00:00Z'),
        end_date: new Date('2026-12-08T00:00:00Z'),
      },
    ]);
    (prisma.dmarc_senders.findMany as jest.Mock).mockResolvedValue([
      {
        id: 's1',
        provider_key: 'provider:klaviyo',
        provider_name: 'Klaviyo',
        classification: 'IDENTIFIED',
        total_messages: 100,
        passing_messages: 100,
        failing_messages: 0,
        dmarc_pass_count: 100,
        dmarc_sender_decisions: { status: 'APPROVED' },
      },
      {
        id: 's2',
        provider_key: 'unknown:203.0.113.9',
        provider_name: 'Unknown sender',
        classification: 'UNKNOWN',
        total_messages: 10,
        passing_messages: 0,
        failing_messages: 10,
        dmarc_pass_count: 0,
        dmarc_sender_decisions: { status: 'BLOCKED' },
      },
    ]);

    (prisma.dmarc_report_records.findMany as jest.Mock).mockResolvedValue([
      rec('Klaviyo', '198.51.100.10', 100, true),
      rec(null, '203.0.113.9', 10, false),
    ]);
    const ready = await service.getReadiness('dom-1', 'user-1');
    expect(ready.status).toBe('READY_FOR_QUARANTINE');
    expect(ready.blockedSenders).toBe(1);

    // An IGNORED unauthenticated sender must block enforcement
    (prisma.dmarc_senders.findMany as jest.Mock).mockResolvedValue([
      {
        id: 's1',
        provider_key: 'provider:klaviyo',
        provider_name: 'Klaviyo',
        classification: 'IDENTIFIED',
        total_messages: 100,
        passing_messages: 100,
        failing_messages: 0,
        dmarc_pass_count: 100,
        dmarc_sender_decisions: { status: 'APPROVED' },
      },
      {
        id: 's3',
        provider_key: 'provider:shopify',
        provider_name: 'Shopify',
        classification: 'IDENTIFIED',
        total_messages: 20,
        passing_messages: 0,
        failing_messages: 20,
        dmarc_pass_count: 0,
        dmarc_sender_decisions: { status: 'IGNORED' },
      },
    ]);

    (prisma.dmarc_report_records.findMany as jest.Mock).mockResolvedValue([
      rec('Klaviyo', '198.51.100.10', 100, true),
      rec('Shopify', '198.51.100.20', 20, false),
    ]);
    const blockedByIgnored = await service.getReadiness('dom-1', 'user-1');
    expect(blockedByIgnored.status).toBe('ACTION_REQUIRED');
    expect(blockedByIgnored.actionableSenders.length).toBeGreaterThan(0);
  });

  it('preserves existing tags, deduplicates rua case-insensitively, and warns on malformed DMARC records', async () => {
    const mocks = makeMocks();
    (mocks.config.get as jest.Mock).mockImplementation(
      (key: string, fb: unknown) =>
        key === 'DMARC_INBOUND_DOMAIN' ? 'reports.domainpulse.test' : fb,
    );
    (
      mocks.prisma.dmarc_reporting_addresses.create as jest.Mock
    ).mockResolvedValue({
      id: 'addr-1',
      local_part: 'dmarc-abc',
      reporting_address: 'dmarc-abc@reports.domainpulse.test',
    });

    (mocks.dns.resolveTxt as jest.Mock).mockResolvedValue([
      [
        'v=DMARC1; p=quarantine; adkim=s; rua=MAILTO:dmarc-abc@reports.domainpulse.test,mailto:sec@seller.example; ruf=mailto:forensics@seller.example',
      ],
    ]);

    const helper = await mocks.service.getSetupHelper('dom-1', 'user-1');
    expect(helper.malformedRecord).toBe(false);
    expect(helper.newRecord).toContain('p=quarantine');
    expect(helper.newRecord).toContain('adkim=s');
    expect(helper.newRecord).toContain('ruf=mailto:forensics@seller.example');
    expect(
      helper.newRecord?.match(/dmarc-abc@reports\.domainpulse\.test/gi),
    ).toHaveLength(1);

    // Malformed record
    (mocks.dns.resolveTxt as jest.Mock).mockResolvedValue([
      ['v=DMARC1; p=bogus'],
    ]);
    const malformed = await mocks.service.getSetupHelper('dom-1', 'user-1');
    expect(malformed.malformedRecord).toBe(true);
    expect(malformed.warning).toBeTruthy();
    expect(malformed.newRecord).toBe(
      'v=DMARC1; p=none; rua=mailto:dmarc-abc@reports.domainpulse.test',
    );
  });
  it('retention purge deletes expired imports/files and prunes sender aggregates that lost all supporting records', async () => {
    const { service, prisma, storage } = makeMocks();
    const p = mp(prisma);
    p.dmarc_report_imports.findMany.mockResolvedValue([
      { id: 'imp-old', storage_key: 'k-old', domain_id: 'dom-1' },
    ]);
    p.dmarc_report_imports.deleteMany = jest
      .fn()
      .mockResolvedValue({ count: 1 });
    p.dmarc_report_records.findMany.mockResolvedValue([]);

    await expect(service.purgeExpiredImports(100)).resolves.toEqual({
      deletedCount: 1,
    });
    expect(
      mp(storage as unknown as PrismaService).deleteObject,
    ).toHaveBeenCalledWith('k-old');
    expect(p.dmarc_report_imports.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['imp-old'] } },
    });
    expect(p.dmarc_senders.deleteMany).toHaveBeenCalledWith({
      where: { domain_id: 'dom-1', provider_key: { notIn: [] } },
    });
  });

  it('retention purge keeps DB rows whose storage delete failed and deletes only the rest', async () => {
    const { service, prisma, storage } = makeMocks();
    const p = mp(prisma);
    p.dmarc_report_imports.findMany.mockResolvedValue([
      { id: 'imp-ok', storage_key: 'k-ok', domain_id: 'dom-1' },
      { id: 'imp-bad', storage_key: 'k-bad', domain_id: 'dom-1' },
    ]);
    p.dmarc_report_imports.deleteMany = jest
      .fn()
      .mockResolvedValue({ count: 1 });
    p.dmarc_report_records.findMany.mockResolvedValue([]);
    const del = mp(storage as unknown as PrismaService)
      .deleteObject as unknown as jest.Mock;
    del.mockImplementation((key: string) =>
      key === 'k-bad'
        ? Promise.reject(new Error('s3 down'))
        : Promise.resolve(),
    );

    await expect(service.purgeExpiredImports(100)).resolves.toEqual({
      deletedCount: 1,
    });
    expect(p.dmarc_report_imports.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['imp-ok'] } },
    });
  });
});

describe('DmarcService sender aggregation atomicity', () => {
  it('takes a per-domain advisory lock inside one transaction before reading and writing', async () => {
    const { services, prisma } = makeMocks();
    const p = mp(prisma);
    const order: string[] = [];
    (prisma.$executeRaw as unknown as jest.Mock).mockImplementation(() => {
      order.push('lock');
      return Promise.resolve(1);
    });
    p.dmarc_report_records.findMany.mockImplementation(() => {
      order.push('read');
      return Promise.resolve([]);
    });
    p.dmarc_senders.deleteMany.mockImplementation(() => {
      order.push('delete');
      return Promise.resolve({ count: 0 });
    });

    await services.senders.aggregateSenders('dom-1');

    expect(p.$transaction).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['lock', 'read', 'delete']);
  });
});

describe('DmarcService batch-2 reliability', () => {
  const p2002 = () =>
    new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: 'test',
    });
  const xmlFile = () => ({
    originalname: 'report.xml',
    mimetype: 'application/xml',
    size: 20,
    buffer: Buffer.from('<feedback></feedback>'),
  });
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

  describe('upload', () => {
    it('handles a concurrent duplicate upload (P2002) without a 500, removes the orphan file and enqueues nothing', async () => {
      const { service, prisma, storage, queue } = makeMocks();
      (prisma.dmarc_report_imports.create as jest.Mock).mockRejectedValue(
        p2002(),
      );
      (prisma.dmarc_report_imports.findFirst as jest.Mock)
        .mockResolvedValueOnce(null) // pre-check: not yet visible
        .mockResolvedValueOnce({ id: 'winner-1', received_at: new Date() });

      const res = await service.uploadReport('dom-1', 'user-1', xmlFile());

      expect(res).toMatchObject({
        duplicate: true,
        status: 'DUPLICATE',
        importId: 'winner-1',
      });
      expect(
        (storage as unknown as Record<string, jest.Mock>).deleteObject,
      ).toHaveBeenCalledWith('k1');
      expect(
        (queue as unknown as Record<string, jest.Mock>).add,
      ).not.toHaveBeenCalled();
    });

    it('removes the stored file and rethrows when the import row cannot be created for another reason', async () => {
      const { service, prisma, storage } = makeMocks();
      (prisma.dmarc_report_imports.create as jest.Mock).mockRejectedValue(
        new Error('db down'),
      );
      await expect(
        service.uploadReport('dom-1', 'user-1', xmlFile()),
      ).rejects.toThrow('db down');
      expect(
        (storage as unknown as Record<string, jest.Mock>).deleteObject,
      ).toHaveBeenCalledTimes(1);
    });

    it('keeps the upload QUEUED (recoverable) when the queue is unavailable instead of failing the request', async () => {
      const { service, queue } = makeMocks();
      (queue as unknown as Record<string, jest.Mock>).add.mockRejectedValue(
        new Error('redis down'),
      );
      const res = await service.uploadReport('dom-1', 'user-1', xmlFile());
      expect(res).toMatchObject({ status: 'QUEUED', duplicate: false });
    });
  });

  describe('recoverStuckImports', () => {
    const input = { batchSize: 100, minAgeMinutes: 10, maxAgeHours: 6 };

    it('re-enqueues stuck QUEUED/PROCESSING imports, fails very old ones and only looks at old pending rows', async () => {
      const { service, prisma, queue } = makeMocks();
      const findMany = mp(prisma).dmarc_report_imports.findMany;
      findMany.mockResolvedValue([
        {
          id: 'a',
          domain_id: 'dom-1',
          user_id: 'u1',
          status: 'QUEUED',
          received_at: minutesAgo(20),
        },
        {
          id: 'b',
          domain_id: 'dom-1',
          user_id: 'u1',
          status: 'PROCESSING',
          received_at: minutesAgo(30),
        },
        {
          id: 'c',
          domain_id: 'dom-1',
          user_id: 'u1',
          status: 'QUEUED',
          received_at: minutesAgo(7 * 60),
        },
      ]);

      const result = await service.recoverStuckImports(input);

      expect(result).toEqual({ requeued: 2, expired: 1, failedToEnqueue: 0 });
      const where = (
        findMany.mock.calls[0] as [{ where: { OR: unknown[] } }]
      )[0].where;
      expect(JSON.stringify(where)).toContain('RECEIVED');
      expect(JSON.stringify(where)).toContain('PROCESSING');
      expect(JSON.stringify(where)).not.toContain('PROCESSED');
      const add = (queue as unknown as Record<string, jest.Mock>).add;
      expect(
        add.mock.calls.map((c: unknown[]) => (c[2] as { jobId: string }).jobId),
      ).toEqual(['dmarc-import-a', 'dmarc-import-b']);
      const updates = (prisma.dmarc_report_imports.update as jest.Mock).mock
        .calls as Array<
        [{ where: { id: string }; data: Record<string, unknown> }]
      >;
      expect(
        updates.find((u) => u[0].where.id === 'c')?.[0].data,
      ).toMatchObject({
        status: 'FAILED',
        error_code: 'STUCK_TIMEOUT',
      });
      expect(updates.find((u) => u[0].where.id === 'b')?.[0].data).toEqual({
        status: 'QUEUED',
        processing_started_at: null,
      });
      expect(updates.find((u) => u[0].where.id === 'a')).toBeUndefined();
    });

    it('ages PROCESSING imports from processing_started_at, not from receipt', async () => {
      const { service, prisma, queue } = makeMocks();
      const findMany = mp(prisma).dmarc_report_imports.findMany;
      findMany.mockResolvedValue([
        {
          id: 'slow',
          domain_id: 'dom-1',
          user_id: 'u1',
          status: 'PROCESSING',
          received_at: minutesAgo(7 * 60), // queued for hours...
          processing_started_at: minutesAgo(20), // ...picked up only 20 min ago
        },
      ]);

      const result = await service.recoverStuckImports(input);

      // Not failed as STUCK_TIMEOUT: the worker only started 20 minutes ago.
      expect(result).toEqual({ requeued: 1, expired: 0, failedToEnqueue: 0 });
      const update = mp(prisma).dmarc_report_imports.update;
      expect((update.mock.calls[0] as [{ data: unknown }])[0].data).toEqual({
        status: 'QUEUED',
        processing_started_at: null,
      });
      expect(
        (queue as unknown as Record<string, jest.Mock>).add,
      ).toHaveBeenCalledTimes(1);

      const where = (
        findMany.mock.calls[0] as [
          { where: { OR: Array<Record<string, unknown>> } },
        ]
      )[0].where;
      expect(where.OR).toHaveLength(2);
      expect(where.OR[1]).toMatchObject({ status: 'PROCESSING' });
      expect(JSON.stringify(where.OR[1])).toContain('processing_started_at');
      // Pending rows are still aged from receipt only.
      expect(where.OR[0]).toMatchObject({
        status: { in: ['RECEIVED', 'QUEUED'] },
      });
    });

    it('stamps processing_started_at when a worker picks an import up', async () => {
      const { service, prisma } = makeMocks();
      mp(prisma).dmarc_report_imports.findUnique.mockResolvedValue({
        id: 'imp-9',
        status: 'QUEUED',
        domain_id: 'dom-1',
        original_name: 'r.xml',
        storage_key: 'k',
      });
      mp(prisma).domains.findUnique.mockResolvedValue(null);
      await service.processImport('imp-9').catch(() => undefined);
      const [first] = mp(prisma).dmarc_report_imports.update.mock.calls[0] as [
        { data: Record<string, unknown> },
      ];
      expect(first.data.status).toBe('PROCESSING');
      expect(first.data.processing_started_at).toBeInstanceOf(Date);
    });

    it('removes a retained finished job (BullMQ would ignore the add) and skips imports whose job is still live', async () => {
      const { service, prisma, queue } = makeMocks();
      (prisma.dmarc_report_imports.findMany as jest.Mock).mockResolvedValue([
        {
          id: 'done',
          domain_id: 'dom-1',
          user_id: 'u1',
          status: 'QUEUED',
          received_at: minutesAgo(20),
        },
        {
          id: 'live',
          domain_id: 'dom-1',
          user_id: 'u1',
          status: 'QUEUED',
          received_at: minutesAgo(20),
        },
      ]);
      const remove = jest.fn().mockResolvedValue(undefined);
      (queue as unknown as Record<string, jest.Mock>).getJob.mockImplementation(
        (id: string) =>
          Promise.resolve(
            id === 'dmarc-import-done'
              ? { getState: () => Promise.resolve('failed'), remove }
              : {
                  getState: () => Promise.resolve('active'),
                  remove: jest.fn(),
                },
          ),
      );

      const result = await service.recoverStuckImports(input);

      expect(remove).toHaveBeenCalledTimes(1);
      expect(result.requeued).toBe(1);
      const add = (queue as unknown as Record<string, jest.Mock>).add;
      expect(add).toHaveBeenCalledTimes(1);
      expect((add.mock.calls[0] as unknown[])[2]).toMatchObject({
        jobId: 'dmarc-import-done',
      });
    });

    it('counts imports it could not enqueue (Redis still down) and leaves them for the next sweep', async () => {
      const { service, prisma, queue } = makeMocks();
      (prisma.dmarc_report_imports.findMany as jest.Mock).mockResolvedValue([
        {
          id: 'a',
          domain_id: 'dom-1',
          user_id: 'u1',
          status: 'PROCESSING',
          received_at: minutesAgo(20),
        },
      ]);
      (queue as unknown as Record<string, jest.Mock>).add.mockRejectedValue(
        new Error('redis down'),
      );
      const result = await service.recoverStuckImports(input);
      expect(result).toEqual({ requeued: 0, expired: 0, failedToEnqueue: 1 });
      // status untouched so the next sweep still sees it
      expect(mp(prisma).dmarc_report_imports.update).not.toHaveBeenCalled();
    });
  });

  describe('readiness', () => {
    const sevenDays = [
      {
        begin_date: new Date('2026-12-01T00:00:00Z'),
        end_date: new Date('2026-12-09T00:00:00Z'),
      },
    ];
    const sender = (key: string, name: string, decision: string | null) => ({
      id: key,
      provider_key: key,
      provider_name: name,
      classification: 'IDENTIFIED',
      total_messages: 500,
      passing_messages: 0,
      failing_messages: 500, // all-time totals deliberately misleading
      dmarc_pass_count: 0,
      dmarc_sender_decisions: decision ? { status: decision } : null,
    });

    it('does not let an undecided sender that passes DMARC block enforcement', async () => {
      const { service, prisma } = makeMocks();
      (prisma.dmarc_reports.findMany as jest.Mock).mockResolvedValue(sevenDays);
      (prisma.dmarc_senders.findMany as jest.Mock).mockResolvedValue([
        sender('provider:klaviyo', 'Klaviyo', null),
        sender('provider:shopify', 'Shopify', 'UNREVIEWED'),
      ]);
      (prisma.dmarc_report_records.findMany as jest.Mock).mockResolvedValue([
        rec('Klaviyo', '198.51.100.10', 80, true),
        rec('Shopify', '198.51.100.20', 40, true),
      ]);
      const res = await service.getReadiness('dom-1', 'user-1');
      expect(res.status).toBe('READY_FOR_QUARANTINE');
      expect(res.fixSendersFirst).toBe(0);
      expect(res.unresolvedDecisions).toBe(2);
    });

    it('ignores a sender whose only failures are outside the recent window', async () => {
      const { service, prisma } = makeMocks();
      (prisma.dmarc_reports.findMany as jest.Mock).mockResolvedValue(sevenDays);
      (prisma.dmarc_senders.findMany as jest.Mock).mockResolvedValue([
        sender('provider:klaviyo', 'Klaviyo', 'APPROVED'),
        sender('provider:oldsender', 'Old sender', null),
      ]);
      // Only Klaviyo has records inside the window.
      (prisma.dmarc_report_records.findMany as jest.Mock).mockResolvedValue([
        rec('Klaviyo', '198.51.100.10', 120, true),
      ]);
      const res = await service.getReadiness('dom-1', 'user-1');
      expect(res.status).toBe('READY_FOR_QUARANTINE');
      expect(res.outdatedSenders).toBe(1);

      const where = (
        (prisma.dmarc_report_records.findMany as jest.Mock).mock.calls[0] as [
          { where: { dmarc_reports: { end_date: { gte: Date } } } },
        ]
      )[0].where;
      const ageDays =
        (Date.now() - where.dmarc_reports.end_date.gte.getTime()) / 86_400_000;
      expect(Math.round(ageDays)).toBe(30);
    });

    it('still blocks on a recent failing sender', async () => {
      const { service, prisma } = makeMocks();
      (prisma.dmarc_reports.findMany as jest.Mock).mockResolvedValue(sevenDays);
      (prisma.dmarc_senders.findMany as jest.Mock).mockResolvedValue([
        sender('provider:klaviyo', 'Klaviyo', 'APPROVED'),
      ]);
      (prisma.dmarc_report_records.findMany as jest.Mock).mockResolvedValue([
        rec('Klaviyo', '198.51.100.10', 100, true),
        rec('Klaviyo', '198.51.100.11', 30, false),
      ]);
      const res = await service.getReadiness('dom-1', 'user-1');
      expect(res.status).toBe('ACTION_REQUIRED');
      expect(res.fixSendersFirst).toBe(1);
    });
  });

  describe('stats and time series', () => {
    it('returns domain-level pass statistics, with a null rate when there is no data', async () => {
      const { service, prisma } = makeMocks();
      (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([
        {
          total: 200n,
          passing: 150n,
          spf_pass: 160n,
          dkim_pass: 140n,
          quarantined: 10n,
          rejected: 5n,
          reports: 4n,
        },
      ]);
      const stats = await service.getStats('dom-1', 'user-1', 30);
      expect(stats).toMatchObject({
        windowDays: 30,
        totalMessages: 200,
        dmarcPassMessages: 150,
        dmarcFailMessages: 50,
        dmarcPassRate: 75,
        reports: 4,
      });

      (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([]);
      const empty = await service.getStats('dom-1', 'user-1', 9999);
      expect(empty.dmarcPassRate).toBeNull();
      expect(empty.windowDays).toBe(120); // clamped to retention
    });

    it('returns an ordered daily series and enforces domain access first', async () => {
      const { service, prisma } = makeMocks();
      (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([
        { day: new Date('2026-12-01T00:00:00Z'), total: 100n, passing: 90n },
        { day: new Date('2026-12-02T00:00:00Z'), total: 0n, passing: 0n },
      ]);
      const series = await service.getTimeSeries('dom-1', 'user-1', 7);
      expect(series.points).toEqual([
        {
          date: '2026-12-01',
          totalMessages: 100,
          dmarcPassMessages: 90,
          dmarcFailMessages: 10,
          dmarcPassRate: 90,
        },
        {
          date: '2026-12-02',
          totalMessages: 0,
          dmarcPassMessages: 0,
          dmarcFailMessages: 0,
          dmarcPassRate: null,
        },
      ]);

      (prisma.domains.findFirst as jest.Mock).mockResolvedValue(null);
      (prisma.domains.findUnique as jest.Mock).mockResolvedValue(null);
      await expect(service.getTimeSeries('dom-x', 'user-1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
