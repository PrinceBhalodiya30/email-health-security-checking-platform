import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { gzipSync } from 'node:zlib';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StoragePort } from '../../../infrastructure/storage/storage.port';
import { DmarcReportParserService } from './dmarc-report-parser.service';
import { DmarcService } from './dmarc.service';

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
    dmarc_reporting_addresses: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      update: jest.fn(),
    },
    dmarc_report_imports: {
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
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(prisma),
    ),
  } as unknown as PrismaService;

  const queue = {
    add: jest.fn().mockResolvedValue({ id: 'job-1' }),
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
  const service = new DmarcService(prisma, parser, queue, storage, dns, config);

  return { service, prisma, queue, storage, dns, config };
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
        provider_name: 'Unknown sender',
        classification: 'UNKNOWN',
        total_messages: 10,
        passing_messages: 0,
        failing_messages: 10,
        dmarc_pass_count: 0,
        dmarc_sender_decisions: { status: 'BLOCKED' },
      },
    ]);

    const ready = await service.getReadiness('dom-1', 'user-1');
    expect(ready.status).toBe('READY_FOR_QUARANTINE');
    expect(ready.blockedSenders).toBe(1);

    // An IGNORED unauthenticated sender must block enforcement
    (prisma.dmarc_senders.findMany as jest.Mock).mockResolvedValue([
      {
        id: 's1',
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
        provider_name: 'Shopify',
        classification: 'IDENTIFIED',
        total_messages: 20,
        passing_messages: 0,
        failing_messages: 20,
        dmarc_pass_count: 0,
        dmarc_sender_decisions: { status: 'IGNORED' },
      },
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
});
