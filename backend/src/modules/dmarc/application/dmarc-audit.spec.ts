import { recordMatchesDomain } from '../domain/dmarc-upload';
import { createDmarcServices } from './dmarc-services.factory';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StoragePort } from '../../../infrastructure/storage/storage.port';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { DmarcReportParserService } from './dmarc-report-parser.service';

/** Regression tests for the DMARC 3.3-3.7 audit. */
function setup(txt: string[][] | 'missing' = 'missing') {
  const prisma = {
    domains: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: 'dom-1', name: 'seller.example' }),
      findUnique: jest.fn().mockResolvedValue({ dns_provider: null }),
    },
    scans: { findFirst: jest.fn().mockResolvedValue(null) },
    dmarc_reporting_addresses: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'a1',
        local_part: 'dmarc-abc',
        reporting_address: 'dmarc-abc@reports.example.net',
      }),
    },
    dmarc_senders: { findMany: jest.fn().mockResolvedValue([]) },
    dmarc_report_records: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  } as unknown as PrismaService;
  const resolveTxt = jest.fn((host: string) => {
    if (host.includes('._report._dmarc.')) {
      return Promise.reject(new DnsLookupError('NXDOMAIN', 'missing'));
    }
    return txt === 'missing'
      ? Promise.reject(new DnsLookupError('NXDOMAIN', 'missing'))
      : Promise.resolve(txt);
  });
  const dns = { resolveTxt } as unknown as DnsResolver;
  const config = {
    get: jest.fn((key: string, fb: unknown) =>
      key === 'DMARC_INBOUND_DOMAIN' ? 'reports.example.net' : fb,
    ),
  } as unknown as ConfigService;
  const services = createDmarcServices({
    prisma: prisma,
    parser: new DmarcReportParserService(),
    queue: { add: jest.fn(), getJob: jest.fn() } as unknown as Queue,
    storage: {} as StoragePort,
    dns: dns,
    config: config,
  });
  const service = services.service;
  return { service, prisma, resolveTxt };
}

const record = (over: Record<string, unknown>) => ({
  provider_hint: null,
  source_ip: '203.0.113.9',
  reverse_dns: null,
  message_count: 10,
  dmarc_pass: false,
  spf_result: 'FAIL',
  dkim_result: 'FAIL',
  spf_domain: null,
  dkim_domains: [],
  spf_aligned: false,
  dkim_aligned: false,
  disposition: 'NONE',
  dmarc_reports: { end_date: new Date('2026-12-01T00:00:00Z') },
  ...over,
});

describe('DMARC sender list (3.3 / 3.4)', () => {
  it('returns alignment, receiver decisions, hostnames and a recommendation per sender', async () => {
    const { service, prisma } = setup();
    (prisma.dmarc_senders.findMany as jest.Mock).mockResolvedValue([
      {
        id: 's1',
        provider_key: 'provider:klaviyo',
        provider_name: 'Klaviyo',
        source_ips: ['198.51.100.1'],
        classification: 'IDENTIFIED',
        total_messages: 100,
        passing_messages: 60,
        failing_messages: 40,
        spf_pass_count: 100,
        dkim_pass_count: 60,
        dmarc_pass_count: 60,
        evidence: {},
        last_seen_at: new Date(),
        dmarc_sender_decisions: null,
      },
    ]);
    (prisma.dmarc_report_records.findMany as jest.Mock).mockResolvedValue([
      record({
        provider_hint: 'Klaviyo',
        source_ip: '198.51.100.1',
        reverse_dns: 'mail.klaviyo.com',
        message_count: 60,
        dmarc_pass: true,
        spf_result: 'PASS',
        dkim_result: 'PASS',
        dkim_aligned: true,
      }),
      record({
        provider_hint: 'Klaviyo',
        source_ip: '198.51.100.1',
        message_count: 40,
        spf_result: 'PASS',
        disposition: 'QUARANTINE',
      }),
    ]);
    const [sender] = await service.listSenders('dom-1', 'user-1');
    expect(sender).toMatchObject({
      providerName: 'Klaviyo',
      dkimAlignedCount: 60,
      spfAlignedCount: 0,
      receiverDecisions: { NONE: 60, QUARANTINE: 40, REJECT: 0 },
      reverseDns: ['mail.klaviyo.com'],
      status: 'UNREVIEWED',
      countsAsLegitimate: true,
    });
    expect(sender.recommendation).toMatch(/Klaviyo/);
  });

  it('does not count a BLOCKED sender as legitimate', async () => {
    const { service, prisma } = setup();
    (prisma.dmarc_senders.findMany as jest.Mock).mockResolvedValue([
      {
        id: 's9',
        provider_key: 'unknown:203.0.113.9',
        provider_name: 'Unknown sender',
        source_ips: ['203.0.113.9'],
        classification: 'UNKNOWN',
        total_messages: 10,
        passing_messages: 0,
        failing_messages: 10,
        spf_pass_count: 0,
        dkim_pass_count: 0,
        dmarc_pass_count: 0,
        evidence: {},
        last_seen_at: new Date(),
        dmarc_sender_decisions: { status: 'BLOCKED' },
      },
    ]);
    (prisma.dmarc_report_records.findMany as jest.Mock).mockResolvedValue([
      record({}),
    ]);
    const [sender] = await service.listSenders('dom-1', 'user-1');
    expect(sender.countsAsLegitimate).toBe(false);
    expect(sender.recommendation).toMatch(/spoofing/);
  });
});

describe('DMARC analytics (3.6)', () => {
  it.each([1, 14, 365])('rejects unsupported window %i', async (days) => {
    const { service } = setup();
    await expect(
      service.getAnalytics('dom-1', 'user-1', days),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([7, 30, 90])(
    'returns a zero-filled series for the %i-day window',
    async (days) => {
      const { service } = setup();
      const res = await service.getAnalytics('dom-1', 'user-1', days);
      expect(res.windowDays).toBe(days);
      expect(res.points).toHaveLength(days);
      expect(
        res.points.every(
          (p) => p.totalMessages === 0 && p.dmarcPassRate === null,
        ),
      ).toBe(true);
    },
  );

  it('aggregates pass/fail, failing sources and unknown senders per day', async () => {
    const { service, prisma } = setup();
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const row = (over: Record<string, unknown>) => ({
      day: today,
      source_ip: '203.0.113.9',
      provider_hint: null,
      reverse_dns: null,
      spf_result: 'FAIL',
      dkim_result: 'FAIL',
      dmarc_pass: false,
      disposition: 'NONE',
      messages: 10,
      ...over,
    });
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([
      row({
        provider_hint: 'Klaviyo',
        source_ip: '198.51.100.1',
        dmarc_pass: true,
        spf_result: 'PASS',
        messages: BigInt(90),
      }),
      row({}),
    ]);
    const res = await service.getAnalytics('dom-1', 'user-1', 7);
    const last = res.points.at(-1)!;
    expect(last).toMatchObject({
      totalMessages: 100,
      dmarcPassMessages: 90,
      dmarcFailMessages: 10,
      unknownSenderMessages: 10,
      dmarcPassRate: 90,
    });
    expect(last.topFailingSources[0]).toEqual({
      name: 'Unknown sender (203.0.113.9)',
      messages: 10,
    });
    expect(res.failingSources[0]).toMatchObject({
      name: 'Unknown sender',
      failingMessages: 10,
    });
    expect(res.unknownSenders).toHaveLength(1);
    expect(res.totals.dmarcPassRate).toBe(90);
  });

  it('excludes BLOCKED senders from the unknown list and counts them separately', async () => {
    const { service, prisma } = setup();
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    (prisma.dmarc_senders.findMany as jest.Mock).mockResolvedValue([
      {
        provider_key: 'unknown:203.0.113.9',
        dmarc_sender_decisions: { status: 'BLOCKED' },
      },
    ]);
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([
      {
        day: today,
        source_ip: '203.0.113.9',
        provider_hint: null,
        reverse_dns: null,
        spf_result: 'FAIL',
        dkim_result: 'FAIL',
        dmarc_pass: false,
        disposition: 'REJECT',
        messages: 5,
      },
    ]);
    const res = await service.getAnalytics('dom-1', 'user-1', 7);
    expect(res.points.at(-1)).toMatchObject({
      blockedSenderMessages: 5,
      unknownSenderMessages: 0,
    });
  });
});

describe('DMARC setup helper validation (3.7)', () => {
  it('generates a record with the reporting address and allows copy when valid', async () => {
    const { service } = setup([
      ['v=DMARC1; p=quarantine; rua=mailto:sec@seller.example'],
    ]);
    const res = await service.getSetupHelper('dom-1', 'user-1');
    expect(res.newRecord).toContain('mailto:dmarc-abc@reports.example.net');
    expect(res.newRecord).toContain('mailto:sec@seller.example');
    expect(res.validation.valid).toBe(true);
    expect(res.copyAllowed).toBe(true);
    expect(res.reportingAddressIncluded).toBe(true);
  });

  it('replaces an existing record with invalid values and still returns a copyable valid one', async () => {
    const { service } = setup([['v=DMARC1; p=none; pct=abc']]);
    const res = await service.getSetupHelper('dom-1', 'user-1');
    expect(res.malformedRecord).toBe(true);
    expect(res.warning).toMatch(/pct=/);
    expect(res.copyAllowed).toBe(true);
    expect(res.newRecord).toBe(
      'v=DMARC1; p=none; rua=mailto:dmarc-abc@reports.example.net',
    );
  });

  it('reports a missing external report-authorization record instead of hiding it', async () => {
    const { service, resolveTxt } = setup();
    const res = await service.getSetupHelper('dom-1', 'user-1');
    expect(res.externalReportAuthorization).toEqual({
      required: true,
      verified: false,
    });
    expect(resolveTxt).toHaveBeenCalledWith(
      'seller.example._report._dmarc.reports.example.net',
    );
  });
});

describe('DMARC domain matching (3.2)', () => {
  const matches = recordMatchesDomain;

  it('accepts exact, subdomain and parent-of-managed matches on real domains', () => {
    expect(matches('seller.example', 'seller.example')).toBe(true);
    expect(matches('mail.seller.example', 'seller.example')).toBe(true);
    expect(matches('seller.example', 'shop.seller.example')).toBe(true);
  });

  it('rejects another registrable domain and bare public suffixes', () => {
    expect(matches('other.example', 'seller.example')).toBe(false);
    expect(matches('co.uk', 'shop.co.uk')).toBe(false);
    expect(matches('com', 'seller.com')).toBe(false);
  });
});

describe('DMARC setup helper for a read-only role', () => {
  function viewerSetup(role: 'VIEWER' | 'MEMBER') {
    const upsert = jest.fn();
    const update = jest.fn();
    const create = jest.fn();
    const prisma = {
      domains: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'dom-1',
          name: 'seller.example',
          workspace_id: 'ws-1',
        }),
        findUnique: jest.fn().mockResolvedValue({ dns_provider: null }),
      },
      scans: { findFirst: jest.fn().mockResolvedValue(null) },
      dmarc_reporting_addresses: {
        // No address exists yet: a writer would generate one, a viewer must not.
        findUnique: jest.fn().mockResolvedValue(null),
        upsert,
        update,
        create,
      },
    } as unknown as PrismaService;
    const access = {
      getWorkspaceIdForDomain: jest.fn().mockResolvedValue('ws-1'),
      assertMembership: jest.fn().mockResolvedValue({ role }),
      assertCanOperate: jest.fn(() => {
        if (role === 'VIEWER') throw new ForbiddenException('viewer');
      }),
    } as unknown as WorkspaceAccessService;
    const dns = {
      resolveTxt: jest
        .fn()
        .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'missing')),
    } as unknown as DnsResolver;
    const config = {
      get: jest.fn((key: string, fb: unknown) =>
        key === 'DMARC_INBOUND_DOMAIN' ? 'reports.example.net' : fb,
      ),
    } as unknown as ConfigService;
    const services = createDmarcServices({
      prisma: prisma,
      parser: new DmarcReportParserService(),
      queue: { add: jest.fn(), getJob: jest.fn() } as unknown as Queue,
      storage: {} as StoragePort,
      dns: dns,
      config: config,
      workspaceAccess: access,
    });
    const service = services.service;
    return { service, upsert, update, create };
  }

  it('returns the helper to a VIEWER without creating a reporting address', async () => {
    const { service, upsert, update, create } = viewerSetup('VIEWER');
    const res = await service.getSetupHelper('dom-1', 'viewer-1');
    expect(res).toBeDefined();
    expect(upsert).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});
