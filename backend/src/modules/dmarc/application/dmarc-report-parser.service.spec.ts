import { gzipSync } from 'node:zlib';
import {
  DmarcReportParserService,
  MAX_RECORDS_PER_REPORT,
  UnsafeDmarcReportError,
} from './dmarc-report-parser.service';

const VALID_XML = `<?xml version="1.0"?>
<feedback>
  <report_metadata>
    <org_name>Example Aggregator</org_name>
    <report_id>report-001</report_id>
    <date_range><begin>1760000000</begin><end>1760086400</end></date_range>
  </report_metadata>
  <policy_published><domain>seller.example</domain><adkim>r</adkim><aspf>r</aspf><p>none</p><pct>100</pct></policy_published>
  <record>
    <row><source_ip>192.0.2.10</source_ip><count>12</count>
      <policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>pass</spf></policy_evaluated>
    </row>
    <identifiers><header_from>seller.example</header_from><envelope_from>bounce.klaviyo.com</envelope_from></identifiers>
    <auth_results>
      <dkim><domain>klaviyo.com</domain><result>pass</result></dkim>
      <spf><domain>klaviyo.com</domain><result>pass</result></spf>
    </auth_results>
  </record>
</feedback>`;

function buildStoreZip(
  entries: Array<{ name: string; content: Buffer }>,
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const data = entry.content;
    // CRC32
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    crc = (crc ^ 0xffffffff) >>> 0;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8); // store
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + data.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

describe('DmarcReportParserService', () => {
  const parser = new DmarcReportParserService();

  it('parses a valid aggregate DMARC XML report', () => {
    const parsed = parser.parseXml(Buffer.from(VALID_XML));
    expect(parsed.reportId).toBe('report-001');
    expect(parsed.records).toHaveLength(1);
    expect(parsed.records[0]).toEqual(
      expect.objectContaining({
        sourceIp: '192.0.2.10',
        messageCount: 12,
        dmarcPass: true,
        providerHint: 'Klaviyo',
      }),
    );
  });

  it('does not name a provider from unauthenticated identifiers (spoof resistance)', () => {
    // Envelope-from claims klaviyo.com but SPF FAILED and the klaviyo DKIM
    // signature FAILED: nothing authenticated, so no provider may be assumed.
    const spoofed = VALID_XML.replace(
      '<dkim><domain>klaviyo.com</domain><result>pass</result></dkim>',
      '<dkim><domain>klaviyo.com</domain><result>fail</result></dkim>',
    )
      .replace(
        '<spf><domain>klaviyo.com</domain><result>pass</result></spf>',
        '<spf><domain>klaviyo.com</domain><result>fail</result></spf>',
      )
      .replace(
        '<dkim>pass</dkim><spf>pass</spf>',
        '<dkim>fail</dkim><spf>fail</spf>',
      );
    const parsed = parser.parseXml(Buffer.from(spoofed));
    expect(parsed.records[0].providerHint).toBeNull();
    expect(parsed.records[0].dmarcPass).toBe(false);
  });

  it('uses only the passing identifier when a spoofer mixes failed and passed signatures', () => {
    const mixed = VALID_XML.replace(
      '<dkim><domain>klaviyo.com</domain><result>pass</result></dkim>',
      '<dkim><domain>klaviyo.com</domain><result>fail</result></dkim><dkim><domain>evil.example</domain><result>pass</result></dkim>',
    ).replace(
      '<spf><domain>klaviyo.com</domain><result>pass</result></spf>',
      '<spf><domain>evil.example</domain><result>pass</result></spf>',
    );
    const parsed = parser.parseXml(Buffer.from(mixed));
    expect(parsed.records[0].providerHint).toBeNull();
  });

  it('extracts XML from GZIP, ZIP, and EML containers', async () => {
    const gz = gzipSync(Buffer.from(VALID_XML));
    const gzRes = await parser.extractXmlBuffer(gz, 'report.xml.gz');
    expect(gzRes.detectedType).toBe('GZIP');
    expect(parser.parseXml(gzRes.xmlBuffer).reportId).toBe('report-001');

    const zip = buildStoreZip([
      { name: 'report.xml', content: Buffer.from(VALID_XML) },
    ]);
    const zipRes = await parser.extractXmlBuffer(zip, 'report.zip');
    expect(zipRes.detectedType).toBe('ZIP');
    expect(parser.parseXml(zipRes.xmlBuffer).reportId).toBe('report-001');

    const eml = Buffer.from(
      [
        'From: noreply@aggregator.example',
        'To: dmarc@seller.example',
        'Subject: Report domain: seller.example',
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary="b1"',
        '',
        '--b1',
        'Content-Type: application/xml; name="report.xml"',
        'Content-Disposition: attachment; filename="report.xml"',
        '',
        VALID_XML,
        '--b1--',
      ].join('\r\n'),
    );
    const emlRes = await parser.extractXmlBuffer(eml, 'report.eml');
    expect(emlRes.detectedType).toBe('EML');
    expect(parser.parseXml(emlRes.xmlBuffer).reportId).toBe('report-001');
  });

  it('rejects empty, oversized, corrupted GZIP, corrupted ZIP, and unsupported files', async () => {
    await expect(
      parser.extractXmlBuffer(Buffer.alloc(0), 'empty.xml'),
    ).rejects.toThrow(UnsafeDmarcReportError);

    await expect(
      parser.extractXmlBuffer(
        Buffer.alloc(10 * 1024 * 1024 + 1, 65),
        'big.xml',
      ),
    ).rejects.toThrow(UnsafeDmarcReportError);

    await expect(
      parser.extractXmlBuffer(Buffer.from([0x1f, 0x8b, 0x08, 0xff]), 'bad.gz'),
    ).rejects.toThrow(UnsafeDmarcReportError);

    await expect(
      parser.extractXmlBuffer(
        Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]),
        'bad.zip',
      ),
    ).rejects.toThrow(UnsafeDmarcReportError);

    await expect(
      parser.extractXmlBuffer(Buffer.from('plain text'), 'notes.txt'),
    ).rejects.toThrow(UnsafeDmarcReportError);
  });

  it('rejects GZIP decompression bombs exceeding 25 MB', async () => {
    const oversizedPayload = Buffer.alloc(25 * 1024 * 1024 + 1024, 32);
    const compressed = gzipSync(oversizedPayload);
    await expect(
      parser.extractXmlBuffer(compressed, 'bomb.xml.gz'),
    ).rejects.toThrow(/25 MB limit/i);
  });

  it('rejects ZIP path traversal and multi-report ZIPs', async () => {
    const traversalZip = buildStoreZip([
      { name: '../evil.xml', content: Buffer.from(VALID_XML) },
    ]);
    await expect(
      parser.extractXmlBuffer(traversalZip, 'traversal.zip'),
    ).rejects.toThrow(/Path traversal/i);

    const multiZip = buildStoreZip([
      { name: 'one.xml', content: Buffer.from(VALID_XML) },
      { name: 'two.xml', content: Buffer.from(VALID_XML) },
    ]);
    await expect(
      parser.extractXmlBuffer(multiZip, 'multi.zip'),
    ).rejects.toThrow(/one DMARC report per ZIP/i);
  });

  it('rejects DTD declarations before XML parsing', () => {
    const xml = `<!DOCTYPE feedback [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<feedback><record /></feedback>`;
    expect(() => parser.parseXml(Buffer.from(xml))).toThrow(
      UnsafeDmarcReportError,
    );
  });

  it('rejects malformed XML metadata', () => {
    const xml = `<feedback><policy_published><domain>seller.example</domain><p>none</p></policy_published></feedback>`;
    expect(() => parser.parseXml(Buffer.from(xml))).toThrow(
      /organization name|report ID|date range/i,
    );
  });

  it('rejects oversized decompressed XML', () => {
    const xml = Buffer.alloc(25 * 1024 * 1024 + 1, 32);
    expect(() => parser.parseXml(xml)).toThrow(UnsafeDmarcReportError);
  });
});

function reportXml(opts: {
  adkim?: string;
  aspf?: string;
  headerFrom?: string;
  policyDkim?: string;
  policySpf?: string;
  auth?: string;
  records?: number;
}): string {
  const record = `<record>
    <row><source_ip>192.0.2.77</source_ip><count>3</count>
      <policy_evaluated><disposition>none</disposition>${opts.policyDkim ? `<dkim>${opts.policyDkim}</dkim>` : ''}${opts.policySpf ? `<spf>${opts.policySpf}</spf>` : ''}</policy_evaluated>
    </row>
    <identifiers><header_from>${opts.headerFrom ?? 'seller.example'}</header_from></identifiers>
    ${opts.auth ?? ''}
  </record>`;
  return `<?xml version="1.0"?><feedback>
  <report_metadata><org_name>Agg</org_name><report_id>r-align</report_id><date_range><begin>1760000000</begin><end>1760086400</end></date_range></report_metadata>
  <policy_published><domain>seller.example</domain>${opts.adkim ? `<adkim>${opts.adkim}</adkim>` : ''}${opts.aspf ? `<aspf>${opts.aspf}</aspf>` : ''}<p>none</p></policy_published>
  ${record.repeat(opts.records ?? 1)}
</feedback>`;
}

describe('DmarcReportParserService alignment and caps', () => {
  const parser = new DmarcReportParserService();
  const parse = (xml: string) => parser.parseXml(Buffer.from(xml)).records[0];

  it('passes via DKIM only (receiver verdict authoritative)', () => {
    const r = parse(
      reportXml({
        policyDkim: 'pass',
        policySpf: 'fail',
        auth: '<auth_results><dkim><domain>seller.example</domain><result>pass</result></dkim><spf><domain>bounce.esp.net</domain><result>pass</result></spf></auth_results>',
      }),
    );
    expect(r.dmarcPass).toBe(true);
    expect(r.dkimAligned).toBe(true);
    expect(r.spfAligned).toBe(false);
    expect(r.dkimAlignedLocal).toBe(true);
    expect(r.spfAlignedLocal).toBe(false);
  });

  it('passes via SPF only', () => {
    const r = parse(
      reportXml({
        policyDkim: 'fail',
        policySpf: 'pass',
        auth: '<auth_results><dkim><domain>esp.net</domain><result>pass</result></dkim><spf><domain>mail.seller.example</domain><result>pass</result></spf></auth_results>',
      }),
    );
    expect(r.dmarcPass).toBe(true);
    expect(r.spfAligned).toBe(true);
    expect(r.spfAlignedLocal).toBe(true);
    expect(r.dkimAlignedLocal).toBe(false);
  });

  it('fails when both receiver verdicts fail', () => {
    const r = parse(
      reportXml({
        policyDkim: 'fail',
        policySpf: 'fail',
        auth: '<auth_results><dkim><domain>esp.net</domain><result>pass</result></dkim><spf><domain>esp.net</domain><result>pass</result></spf></auth_results>',
      }),
    );
    expect(r.dmarcPass).toBe(false);
    expect(r.spfAlignedLocal).toBe(false);
    expect(r.dkimAlignedLocal).toBe(false);
  });

  it('keeps a receiver-verified pass when auth_results is missing', () => {
    const r = parse(reportXml({ policyDkim: 'pass', policySpf: 'pass' }));
    expect(r.dmarcPass).toBe(true);
    expect(r.spfResult).toBe('NONE');
    expect(r.dkimResult).toBe('NONE');
    expect(r.dkimAlignedLocal).toBe(false);
  });

  it('falls back to local alignment when policy_evaluated omits fields', () => {
    const r = parse(
      reportXml({
        auth: '<auth_results><dkim><domain>seller.example</domain><result>pass</result></dkim></auth_results>',
      }),
    );
    expect(r.dmarcPass).toBe(true);
    expect(r.dkimAligned).toBe(true);
  });

  it('relaxed mode aligns subdomains, strict mode requires an exact match', () => {
    const auth =
      '<auth_results><dkim><domain>mail.seller.example</domain><result>pass</result></dkim><spf><domain>bounce.seller.example</domain><result>pass</result></spf></auth_results>';
    const relaxed = parse(reportXml({ adkim: 'r', aspf: 'r', auth }));
    expect(relaxed.dkimAlignedLocal).toBe(true);
    expect(relaxed.spfAlignedLocal).toBe(true);
    const strict = parse(reportXml({ adkim: 's', aspf: 's', auth }));
    expect(strict.dkimAlignedLocal).toBe(false);
    expect(strict.spfAlignedLocal).toBe(false);
    const mixed = parse(reportXml({ adkim: 's', aspf: 'r', auth }));
    expect(mixed.dkimAlignedLocal).toBe(false);
    expect(mixed.spfAlignedLocal).toBe(true);
  });

  it('forwarded mail: SPF passes for the forwarder (unaligned) and DKIM broken by a list footer', () => {
    const r = parse(
      reportXml({
        policyDkim: 'fail',
        policySpf: 'fail',
        auth: '<auth_results><dkim><domain>seller.example</domain><result>fail</result></dkim><spf><domain>lists.forwarder.org</domain><result>pass</result></spf></auth_results>',
      }),
    );
    expect(r.spfResult).toBe('PASS');
    expect(r.dkimResult).toBe('FAIL');
    expect(r.dmarcPass).toBe(false);
    expect(r.spfAlignedLocal).toBe(false);
    expect(r.dkimAlignedLocal).toBe(false);
  });

  it('does not treat a DKIM failure for the aligned domain as aligned', () => {
    const r = parse(
      reportXml({
        policyDkim: 'fail',
        auth: '<auth_results><dkim><domain>seller.example</domain><result>fail</result></dkim></auth_results>',
      }),
    );
    expect(r.dkimAlignedLocal).toBe(false);
    expect(r.dmarcPass).toBe(false);
  });

  it('rejects reports exceeding the record cap with a permanent error', () => {
    const xml = reportXml({
      policyDkim: 'pass',
      records: MAX_RECORDS_PER_REPORT + 1,
    });
    expect(() => parser.parseXml(Buffer.from(xml))).toThrow(
      UnsafeDmarcReportError,
    );
    expect(() => parser.parseXml(Buffer.from(xml))).toThrow(
      /exceeds the limit/,
    );
  });

  it('accepts a report at the record cap', () => {
    const xml = reportXml({
      policyDkim: 'pass',
      records: MAX_RECORDS_PER_REPORT,
    });
    expect(parser.parseXml(Buffer.from(xml)).records).toHaveLength(
      MAX_RECORDS_PER_REPORT,
    );
  });
});
