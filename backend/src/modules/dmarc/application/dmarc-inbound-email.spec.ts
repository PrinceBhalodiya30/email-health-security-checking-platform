import { createDmarcServices } from './dmarc-services.factory';
import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { DnsResolver } from '../../../infrastructure/dns/dns-resolver.interface';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StoragePort } from '../../../infrastructure/storage/storage.port';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { DmarcReportParserService } from './dmarc-report-parser.service';
import { UploadedReportFile } from './dmarc.service';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const gen = require('../../../../scripts/generate-dmarc-eml.js') as {
  buildDmarcEml: (o: {
    domain: string;
    to: string;
    format?: string;
    day?: number;
  }) => Buffer;
};

const SECRET = 's'.repeat(40);
const RCPT = 'dmarc-abc123@dmarc-in.example';

function setup(opts: { address?: boolean; existing?: boolean } = {}) {
  const { address = true, existing = false } = opts;
  const prisma = {
    dmarc_reporting_addresses: {
      findFirst: jest
        .fn()
        .mockResolvedValue(address ? { domain_id: 'dom-1' } : null),
    },
    domains: {
      findFirst: jest.fn().mockResolvedValue({ id: 'dom-1', user_id: 'u-1' }),
    },
    dmarc_report_imports: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          existing
            ? { id: 'imp-0', status: 'QUEUED', received_at: new Date() }
            : null,
        ),
      create: jest
        .fn()
        .mockResolvedValue({ id: 'imp-1', received_at: new Date() }),
    },
  };
  const queue = { add: jest.fn().mockResolvedValue({}) };
  const storage = {
    putObject: jest.fn().mockResolvedValue({ storageKey: 'k', sizeBytes: 10 }),
  };
  const config = {
    get: jest.fn((k: string, fallback: unknown) =>
      k === 'DMARC_INBOUND_DOMAIN'
        ? 'dmarc-in.example'
        : k === 'DMARC_INBOUND_WEBHOOK_SECRET'
          ? SECRET
          : fallback,
    ),
  };
  const services = createDmarcServices({
    prisma: prisma as unknown as PrismaService,
    parser: new DmarcReportParserService(),
    queue: queue as unknown as Queue,
    storage: storage as unknown as StoragePort,
    dns: {} as DnsResolver,
    config: config as unknown as ConfigService,
    // Continuous (inbound) processing is Protect-only; this suite exercises an entitled workspace.
    entitlements: {
      getWorkspaceIdForDomain: jest.fn().mockResolvedValue('ws-1'),
      canProcessContinuousDmarc: jest.fn().mockResolvedValue({ allowed: true }),
    } as unknown as EntitlementsService,
  });
  const service = services.service;
  return { service, prisma, queue, storage };
}

const fileOf = (buffer: Buffer): UploadedReportFile => ({
  originalname: 'inbound.eml',
  mimetype: 'message/rfc822',
  size: buffer.length,
  buffer,
});

describe('DmarcService.uploadInboundEmail', () => {
  const eml = gen.buildDmarcEml({ domain: 'shop.example', to: RCPT });

  it('stores raw MIME as .eml, queues one idempotent job', async () => {
    const { service, queue, storage } = setup();
    const res = await service.uploadInboundEmail(
      SECRET,
      RCPT.toUpperCase(),
      fileOf(eml),
    );
    expect(res).toMatchObject({
      importId: 'imp-1',
      status: 'QUEUED',
      duplicate: false,
    });
    const stored = storage.putObject.mock.calls as [{ storageKey: string }][];
    expect(stored[0][0].storageKey).toMatch(/\.eml$/);
    expect(queue.add).toHaveBeenCalledTimes(1);
    const queued = queue.add.mock.calls as [
      string,
      unknown,
      { jobId: string },
    ][];
    expect(queued[0][2].jobId).toBe('dmarc-import-imp-1');
  });

  it('returns DUPLICATE for identical bytes without storing or queueing again', async () => {
    const { service, queue, storage } = setup({ existing: true });
    const res = await service.uploadInboundEmail(SECRET, RCPT, fileOf(eml));
    expect(res).toMatchObject({ status: 'DUPLICATE', duplicate: true });
    expect(storage.putObject).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('rejects a wrong secret (constant-time path) and a missing config', async () => {
    const { service, prisma } = setup();
    await expect(
      service.uploadInboundEmail('x'.repeat(40), RCPT, fileOf(eml)),
    ).rejects.toThrow(UnauthorizedException);
    await expect(
      service.uploadInboundEmail('short', RCPT, fileOf(eml)),
    ).rejects.toThrow(UnauthorizedException);
    expect(prisma.dmarc_reporting_addresses.findFirst).not.toHaveBeenCalled();
  });

  it.each([
    'someone@other.example',
    'dmarc-abc123@evil.dmarc-in.example',
    'bad address@dmarc-in.example',
    'a@dmarc-in.example@dmarc-in.example',
    '',
  ])(
    'rejects recipient %j as unknown without a database lookup',
    async (rcpt) => {
      const { service, prisma } = setup();
      await expect(
        service.uploadInboundEmail(SECRET, rcpt, fileOf(eml)),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.dmarc_reporting_addresses.findFirst).not.toHaveBeenCalled();
    },
  );

  it('rejects a well-formed address that was never issued', async () => {
    const { service } = setup({ address: false });
    await expect(
      service.uploadInboundEmail(SECRET, RCPT, fileOf(eml)),
    ).rejects.toThrow(NotFoundException);
  });

  it('rejects a body that is not a raw email message', async () => {
    const { service, storage } = setup();
    await expect(
      service.uploadInboundEmail(
        SECRET,
        RCPT,
        fileOf(Buffer.from('<feedback/>')),
      ),
    ).rejects.toThrow(BadRequestException);
    expect(storage.putObject).not.toHaveBeenCalled();
  });
});

describe('generated DMARC MIME → existing parser', () => {
  const parser = new DmarcReportParserService();
  it.each(['gzip', 'zip', 'xml'])(
    'extracts and parses a %s attachment',
    async (format) => {
      const msg = gen.buildDmarcEml({
        domain: 'shop.example',
        to: RCPT,
        format,
      });
      const { xmlBuffer, detectedType } = await parser.extractXmlBuffer(
        msg,
        'inbound.eml',
      );
      expect(detectedType).toBe('EML');
      const parsed = parser.parseXml(xmlBuffer);
      expect(parsed.headerFromDomain).toBe('shop.example');
      expect(parsed.records.length).toBe(3);
    },
  );
});

describe('DmarcService.uploadPostmarkInbound', () => {
  const xml = Buffer.from('<feedback><report_metadata/></feedback>');
  const payload = (over: Record<string, unknown> = {}) => ({
    OriginalRecipient: RCPT,
    Attachments: [
      {
        Name: 'google.com!shop.example!1!2.xml',
        Content: xml.toString('base64'),
        ContentType: 'text/xml',
      },
    ],
    ...over,
  });

  it('stores the XML attachment and queues one job', async () => {
    const { service, queue, storage } = setup();
    const res = await service.uploadPostmarkInbound(SECRET, payload());
    expect(res).toMatchObject({ importId: 'imp-1', duplicate: false });
    expect(storage.putObject).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('returns DUPLICATE when the same attachment is redelivered', async () => {
    const { service, queue } = setup({ existing: true });
    const res = await service.uploadPostmarkInbound(SECRET, payload());
    expect(res).toMatchObject({ status: 'DUPLICATE', duplicate: true });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('rejects a wrong secret', async () => {
    const { service } = setup();
    await expect(
      service.uploadPostmarkInbound('x'.repeat(40), payload()),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects an unknown recipient', async () => {
    const { service } = setup({ address: false });
    await expect(
      service.uploadPostmarkInbound(SECRET, payload()),
    ).rejects.toThrow(NotFoundException);
  });

  it('rejects a message with no report attachment', async () => {
    const { service } = setup();
    await expect(
      service.uploadPostmarkInbound(SECRET, payload({ Attachments: [] })),
    ).rejects.toThrow(BadRequestException);
  });

  it.each([
    ['a truthy non-array', 'oops'],
    ['an object', { Name: 'a.xml', Content: 'AAAA' }],
    ['a number', 7],
    ['null', null],
    ['an array holding null/primitives', [null, 5, 'x']],
  ])(
    'does not crash (TypeError) when Attachments is %s',
    async (_label, bad) => {
      const { service } = setup();
      await expect(
        service.uploadPostmarkInbound(
          SECRET,
          payload({ Attachments: bad }) as never,
        ),
      ).rejects.toThrow(BadRequestException);
    },
  );

  it('compares secrets of different lengths without leaking via an early length check', async () => {
    const { service } = setup();
    for (const wrong of ['', 'x', SECRET + 'extra', SECRET.slice(0, -1)]) {
      await expect(
        service.uploadPostmarkInbound(wrong, payload()),
      ).rejects.toThrow(UnauthorizedException);
    }
  });

  it('accepts a "+token" sub-address', async () => {
    const { service } = setup();
    const res = await service.uploadPostmarkInbound(
      SECRET,
      payload({ OriginalRecipient: 'abc123+dmarc-xyz@dmarc-in.example' }),
    );
    expect(res).toMatchObject({ duplicate: false });
  });
});
