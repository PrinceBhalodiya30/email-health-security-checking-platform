import { gzipSync } from 'node:zlib';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { DomainVerificationService } from '../../domains/application/domain-verification.service';
import {
  DmarcXmlParserService,
  MAX_COMPRESSED_DMARC_BYTES,
} from './dmarc-xml-parser.service';
import { DmarcService } from './dmarc.service';

const VALID_DMARC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<feedback>
  <report_metadata>
    <org_name>google.com</org_name>
    <report_id>rep-12345</report_id>
    <date_range>
      <begin>1730000000</begin>
      <end>1730086400</end>
    </date_range>
  </report_metadata>
  <policy_published>
    <domain>mystore.com</domain>
    <p>reject</p>
    <adkim>r</adkim>
    <aspf>r</aspf>
    <pct>100</pct>
  </policy_published>
  <record>
    <row>
      <source_ip>209.85.220.41</source_ip>
      <count>12</count>
      <policy_evaluated>
        <disposition>none</disposition>
        <dkim>pass</dkim>
        <spf>pass</spf>
      </policy_evaluated>
    </row>
    <identifiers>
      <header_from>mystore.com</header_from>
    </identifiers>
    <auth_results>
      <dkim><domain>mystore.com</domain><result>pass</result><selector>google</selector></dkim>
      <spf><domain>mystore.com</domain><result>pass</result></spf>
    </auth_results>
  </record>
  <record>
    <row>
      <source_ip>198.51.100.9</source_ip>
      <count>3</count>
      <policy_evaluated>
        <disposition>reject</disposition>
        <dkim>fail</dkim>
        <spf>fail</spf>
      </policy_evaluated>
    </row>
    <identifiers>
      <header_from>mystore.com</header_from>
    </identifiers>
  </record>
</feedback>`;

describe('Phase 10 DMARC Parser & Service', () => {
  const parser = new DmarcXmlParserService();

  it('parses valid XML and gzip DMARC aggregate reports', () => {
    const rawParsed = parser.parseBuffer(
      Buffer.from(VALID_DMARC_XML, 'utf8'),
      false,
    );
    expect(rawParsed.domain).toBe('mystore.com');
    expect(rawParsed.orgName).toBe('google.com');
    expect(rawParsed.records).toHaveLength(2);
    expect(rawParsed.records[0].dkimAligned).toBe(true);
    expect(rawParsed.records[1].disposition).toBe('REJECT');

    const gzParsed = parser.parseBuffer(
      gzipSync(Buffer.from(VALID_DMARC_XML, 'utf8')),
      true,
    );
    expect(gzParsed.reportId).toBe('rep-12345');
  });

  it('blocks DTD, external entities, entity expansion, decompression bombs, and oversized files', () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><feedback/>`;
    expect(() => parser.parseBuffer(Buffer.from(xxe), false)).toThrow(
      BadRequestException,
    );

    const billionLaughs = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol">]><feedback/>`;
    expect(() => parser.parseBuffer(Buffer.from(billionLaughs), false)).toThrow(
      BadRequestException,
    );

    const oversized = Buffer.alloc(MAX_COMPRESSED_DMARC_BYTES + 10, 'a');
    expect(() => parser.parseBuffer(oversized, false)).toThrow(
      BadRequestException,
    );

    const bomb = gzipSync(Buffer.alloc(3 * 1024 * 1024, 'A'));
    expect(() => parser.parseBuffer(bomb, true)).toThrow(BadRequestException);

    expect(() =>
      parser.parseBuffer(Buffer.from('<not-feedback/>'), false),
    ).toThrow(BadRequestException);
  });

  it('rejects domain mismatch and duplicate report_id and computes aggregate statistics', async () => {
    const domainVerification = {
      assertDomainVerified: jest.fn().mockResolvedValue(undefined),
    } as unknown as DomainVerificationService;

    const prisma = {
      domains: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'dom-1',
          name: 'otherdomain.com',
        }),
      },
      dmarc_reports: {
        findFirst: jest.fn().mockResolvedValue({ id: 'existing' }),
        findMany: jest.fn().mockResolvedValue([
          {
            record_count: 15,
            aligned_count: 12,
            failed_count: 3,
            dmarc_report_records: [
              {
                source_ip: '209.85.220.41',
                count: 12,
                disposition: 'NONE',
                dkim_aligned: true,
                spf_aligned: true,
              },
              {
                source_ip: '198.51.100.9',
                count: 3,
                disposition: 'REJECT',
                dkim_aligned: false,
                spf_aligned: false,
              },
            ],
          },
        ]),
      },
    } as unknown as PrismaService;

    const service = new DmarcService(prisma, parser, domainVerification);

    await expect(
      service.ingestReport({
        organisationId: 'org-1',
        domainId: 'dom-1',
        userId: 'user-1',
        payload: Buffer.from(VALID_DMARC_XML),
        isGzip: false,
      }),
    ).rejects.toThrow(BadRequestException);

    (prisma.domains.findFirst as jest.Mock).mockResolvedValue({
      id: 'dom-1',
      name: 'mystore.com',
    });
    await expect(
      service.ingestReport({
        organisationId: 'org-1',
        domainId: 'dom-1',
        userId: 'user-1',
        payload: Buffer.from(VALID_DMARC_XML),
        isGzip: false,
      }),
    ).rejects.toThrow(ConflictException);

    const summary = await service.getSummary('org-1', 'dom-1');
    expect(summary.totalMessages).toBe(15);
    expect(summary.alignedMessages).toBe(12);
    expect(summary.alignmentRatePercent).toBe(80);
    expect(summary.dispositions.REJECT).toBe(3);
  });

  it('still returns committed DMARC report if post-commit source analysis fails', async () => {
    const parser = new DmarcXmlParserService();
    const domainVerification = {
      assertDomainVerified: jest.fn().mockResolvedValue(undefined),
    } as unknown as DomainVerificationService;
    const tx = {
      dmarc_reports: {
        create: jest.fn().mockResolvedValue({
          id: 'rep-safe-1',
          domain: 'mystore.com',
          org_name: 'google.com',
          report_id: 'r-12345',
          record_count: 15,
          aligned_count: 12,
          failed_count: 3,
        }),
      },
      dmarc_report_records: { createMany: jest.fn().mockResolvedValue({}) },
      audit_logs: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      domains: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'dom-1',
          organisation_id: 'org-1',
          name: 'mystore.com',
        }),
      },
      dmarc_reports: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest
        .fn()
        .mockImplementation((cb: (client: typeof tx) => unknown) => cb(tx)),
    } as unknown as PrismaService;
    const sourceAnalysis = {
      analyzeReportSources: jest
        .fn()
        .mockRejectedValue(new Error('transient analysis error')),
    };

    const service = new DmarcService(
      prisma,
      parser,
      domainVerification,
      undefined,
      sourceAnalysis as never,
    );

    const res = await service.ingestReport({
      organisationId: 'org-1',
      domainId: 'dom-1',
      userId: 'user-1',
      payload: Buffer.from(VALID_DMARC_XML),
      isGzip: false,
    });

    expect(res.id).toBe('rep-safe-1');
    expect(res.recordCount).toBe(15);
    expect(sourceAnalysis.analyzeReportSources).toHaveBeenCalledTimes(1);
  });
});
