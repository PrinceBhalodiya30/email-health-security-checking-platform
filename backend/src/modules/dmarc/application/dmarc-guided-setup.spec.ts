import { createDmarcServices } from './dmarc-services.factory';
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StoragePort } from '../../../infrastructure/storage/storage.port';
import { DmarcReportParserService } from './dmarc-report-parser.service';

const ADDR = 'dmarc-abc@reports.example.net';

function setup(opts: {
  txt?: string[][] | 'missing' | 'servfail';
  dnsProvider?: string | null;
  nameservers?: string[];
  active?: boolean;
}) {
  const imports = {
    aggregate: jest.fn().mockResolvedValue({
      _count: { _all: 2 },
      _min: { received_at: new Date('2026-12-02T00:00:00Z') },
      _max: { received_at: new Date('2026-12-09T00:00:00Z') },
    }),
  };
  const prisma = {
    domains: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ id: 'dom-1', name: 'seller.example' }),
      findUnique: jest
        .fn()
        .mockResolvedValue({ dns_provider: opts.dnsProvider ?? null }),
    },
    scans: {
      findFirst: jest.fn().mockResolvedValue(
        opts.nameservers
          ? {
              scan_results: {
                summary: { domainBasics: { nameservers: opts.nameservers } },
              },
            }
          : null,
      ),
    },
    dmarc_reporting_addresses: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'a1',
        local_part: 'dmarc-abc',
        reporting_address: ADDR,
        active: opts.active ?? true,
      }),
    },
    dmarc_report_imports: imports,
  } as unknown as PrismaService;
  const resolveTxt = jest.fn((host: string) => {
    if (host.includes('._report._dmarc.')) {
      return Promise.reject(new DnsLookupError('NXDOMAIN', 'missing'));
    }
    if (opts.txt === 'servfail') {
      return Promise.reject(new DnsLookupError('SERVFAIL', 'upstream failure'));
    }
    return opts.txt === undefined || opts.txt === 'missing'
      ? Promise.reject(new DnsLookupError('NXDOMAIN', 'missing'))
      : Promise.resolve(opts.txt);
  });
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
    dns: { resolveTxt } as unknown as DnsResolver,
    config: config,
  });
  const service = services.service;
  return { service, imports };
}

describe('DMARC live status', () => {
  it('says not published when no record exists', async () => {
    const { service } = setup({ txt: 'missing' });
    const s = await service.getLiveStatus('dom-1', 'user-1');
    expect(s.state).toBe('NOT_PUBLISHED');
    expect(s.reportingAddressExpected).toBe(true);
    expect(s.reportsProcessed).toBe(2);
    expect(s.firstReportReceivedAt).toBe('2026-12-02T00:00:00.000Z');
    expect(s.lastReportReceivedAt).toBe('2026-12-09T00:00:00.000Z');
  });

  it('is active once the published record includes our address', async () => {
    const { service } = setup({
      txt: [[`v=DMARC1; p=none; rua=mailto:${ADDR}`]],
    });
    const s = await service.getLiveStatus('dom-1', 'user-1');
    expect(s.state).toBe('ACTIVE');
    expect(s.currentPolicy).toBe('none');
  });

  it('asks for the address when a record exists without it', async () => {
    const { service } = setup({ txt: [['v=DMARC1; p=none']] });
    expect((await service.getLiveStatus('dom-1', 'user-1')).state).toBe(
      'PUBLISHED_NO_REPORTING_ADDRESS',
    );
  });

  it('reports a failed lookup instead of claiming the record is missing', async () => {
    const { service } = setup({ txt: 'servfail' });
    expect((await service.getLiveStatus('dom-1', 'user-1')).state).toBe(
      'CHECK_FAILED',
    );
  });
});

describe('DMARC setup guidance', () => {
  it('adds provider steps, and tells the user to edit an existing record', async () => {
    const { service } = setup({
      txt: [['v=DMARC1; p=none']],
      nameservers: ['ns1.domaincontrol.com'],
    });
    const setupView = await service.getSetupHelper('dom-1', 'user-1');
    expect(setupView.guidance.detected).toBe('godaddy');
    const text = setupView.guidance.steps.join(' ');
    expect(text).toContain('Edit that one instead of adding a second');
    expect(text).toContain('"_dmarc"');
  });

  it('tells the user to add a record when none exists, and supports overrides', async () => {
    const { service } = setup({ txt: 'missing', dnsProvider: 'Cloudflare' });
    const base = await service.getSetupHelper('dom-1', 'user-1');
    expect(base.guidance.detected).toBe('cloudflare');
    expect(base.guidance.steps.join(' ')).toContain(
      'Enter type TXT, name "_dmarc"',
    );
    const overridden = await service.getSetupHelper(
      'dom-1',
      'user-1',
      'namecheap',
    );
    expect(overridden.guidance.selected).toBe('namecheap');
    expect(overridden.guidance.detected).toBe('cloudflare');
  });

  it('rejects an unknown provider', async () => {
    const { service } = setup({ txt: 'missing' });
    await expect(
      service.getSetupHelper('dom-1', 'user-1', 'nope'),
    ).rejects.toThrow(BadRequestException);
  });
});
