import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { Injectable } from '@nestjs/common';
import { XMLParser } from 'fast-xml-parser';
import { simpleParser } from 'mailparser';
import * as yauzl from 'yauzl';
import { registrableDomain } from '../../../common/domain/registrable-domain';
import { SENDER_PLATFORMS } from '../../scanner/domain/sender-platforms';

const MAX_RAW_BYTES = 10 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 25 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 20;
/** Hard cap on <record> rows per report; larger reports are rejected (permanent error) before the XML tree is built. */
export const MAX_RECORDS_PER_REPORT = 20_000;

export type AlignmentMode = 'relaxed' | 'strict';

function domainsAligned(
  headerFrom: string,
  authDomain: string | null,
  mode: AlignmentMode,
): boolean {
  if (!authDomain) return false;
  const a = headerFrom.trim().toLowerCase().replace(/\.$/, '');
  const b = authDomain.trim().toLowerCase().replace(/\.$/, '');
  if (!a || !b) return false;
  if (mode === 'strict') return a === b;
  const ra = registrableDomain(a);
  const rb = registrableDomain(b);
  return ra !== null && ra === rb;
}

function countRecordTags(xml: string): number {
  let count = 0;
  let idx = xml.indexOf('<record');
  while (idx !== -1) {
    const next = xml.charCodeAt(idx + 7);
    // Only count <record> / <record ...>, not <record_something>.
    if (
      next === 62 ||
      next === 32 ||
      next === 47 ||
      next === 10 ||
      next === 13 ||
      next === 9
    )
      count++;
    idx = xml.indexOf('<record', idx + 7);
  }
  return count;
}

export interface ParsedDmarcRecord {
  sourceIp: string;
  messageCount: number;
  disposition: 'NONE' | 'QUARANTINE' | 'REJECT';
  spfDomain: string | null;
  spfResult: 'PASS' | 'FAIL' | 'NEUTRAL' | 'TEMPERROR' | 'PERMERROR' | 'NONE';
  /** Receiver verdict (policy_evaluated.spf); authoritative for dmarcPass. */
  spfAligned: boolean;
  /** Alignment computed locally from header_from vs SPF domain using aspf. Not persisted. */
  spfAlignedLocal: boolean;
  dkimDomains: string[];
  dkimResult: 'PASS' | 'FAIL' | 'NEUTRAL' | 'TEMPERROR' | 'PERMERROR' | 'NONE';
  /** Receiver verdict (policy_evaluated.dkim); authoritative for dmarcPass. */
  dkimAligned: boolean;
  /** Alignment computed locally from header_from vs DKIM d= domains using adkim. Not persisted. */
  dkimAlignedLocal: boolean;
  dmarcPass: boolean;
  envelopeFrom: string | null;
  headerFrom: string;
  providerHint: string | null;
  reverseDns: null;
}

export interface ParsedDmarcReport {
  orgName: string;
  reportId: string;
  beginDate: Date;
  endDate: Date;
  publishedPolicy: Record<string, unknown>;
  headerFromDomain: string;
  records: ParsedDmarcRecord[];
  xmlSha256: string;
}

export class UnsafeDmarcReportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeDmarcReportError';
  }
}

@Injectable()
export class DmarcReportParserService {
  async extractXmlBuffer(
    buffer: Buffer,
    fileName: string,
  ): Promise<{
    xmlBuffer: Buffer;
    detectedType: 'XML' | 'GZIP' | 'ZIP' | 'EML';
  }> {
    if (buffer.byteLength === 0) {
      throw new UnsafeDmarcReportError('The uploaded report file is empty.');
    }
    if (buffer.byteLength > MAX_RAW_BYTES) {
      throw new UnsafeDmarcReportError(
        'The uploaded report exceeds the 10 MB limit.',
      );
    }

    const lowerName = fileName.toLowerCase();
    if (
      /\.eml$/.test(lowerName) ||
      buffer.subarray(0, 5).toString('ascii').startsWith('From ')
    ) {
      const parsed = await simpleParser(buffer);
      for (const attachment of parsed.attachments ?? []) {
        const name = (attachment.filename ?? '').toLowerCase();
        if (
          name.endsWith('.xml') ||
          name.endsWith('.gz') ||
          name.endsWith('.zip')
        ) {
          const extracted = await this.extractXmlBuffer(
            attachment.content,
            attachment.filename ?? name,
          );
          return {
            xmlBuffer: extracted.xmlBuffer,
            detectedType: 'EML',
          };
        }
        if (attachment.content.subarray(0, 64).toString('utf8').includes('<')) {
          return { xmlBuffer: attachment.content, detectedType: 'EML' };
        }
      }
      throw new UnsafeDmarcReportError(
        'The EML file contains no supported DMARC report attachment.',
      );
    }

    if (
      /\.gz$/.test(lowerName) ||
      buffer.subarray(0, 2).equals(Buffer.from([0x1f, 0x8b]))
    ) {
      const decompressed = await this.gunzipSafe(buffer);
      return { xmlBuffer: decompressed, detectedType: 'GZIP' };
    }

    if (
      /\.zip$/.test(lowerName) ||
      buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    ) {
      return { xmlBuffer: await this.readSafeZip(buffer), detectedType: 'ZIP' };
    }

    if (
      lowerName.endsWith('.xml') ||
      buffer.subarray(0, 1024).toString('utf8').includes('<feedback')
    ) {
      return { xmlBuffer: buffer, detectedType: 'XML' };
    }

    throw new UnsafeDmarcReportError(
      'Unsupported report format. Upload XML, GZIP, ZIP or EML.',
    );
  }

  private async gunzipSafe(buffer: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const gunzipStream = createGunzip();
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let settled = false;

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        gunzipStream.destroy();
        reject(err);
      };

      gunzipStream.on('data', (chunk: Buffer) => {
        totalBytes += chunk.byteLength;
        if (totalBytes > MAX_DECOMPRESSED_BYTES) {
          fail(
            new UnsafeDmarcReportError(
              'The decompressed report exceeds the 25 MB limit.',
            ),
          );
          return;
        }
        chunks.push(chunk);
      });

      gunzipStream.on('end', () => {
        if (settled) return;
        settled = true;
        resolve(Buffer.concat(chunks));
      });

      gunzipStream.on('error', () => {
        fail(new UnsafeDmarcReportError('Invalid or corrupted GZIP report.'));
      });

      Readable.from(buffer).pipe(gunzipStream);
    });
  }

  parseXml(xmlBuffer: Buffer): ParsedDmarcReport {
    const xml = xmlBuffer.toString('utf8');
    if (xml.length > MAX_DECOMPRESSED_BYTES) {
      throw new UnsafeDmarcReportError(
        'The XML report exceeds the decompressed size limit.',
      );
    }
    if (
      /<!DOCTYPE/i.test(xml) ||
      /<!ENTITY/i.test(xml) ||
      /SYSTEM\s+["']|PUBLIC\s+["']/i.test(xml)
    ) {
      throw new UnsafeDmarcReportError(
        'DTD and external entity declarations are not allowed.',
      );
    }
    if (!/<feedback\b/i.test(xml)) {
      throw new UnsafeDmarcReportError(
        'The XML document is not a DMARC aggregate feedback report.',
      );
    }

    if (countRecordTags(xml) > MAX_RECORDS_PER_REPORT) {
      throw new UnsafeDmarcReportError(
        `The DMARC report exceeds the limit of ${MAX_RECORDS_PER_REPORT} records.`,
      );
    }

    const parser = new XMLParser({
      ignoreAttributes: true,
      processEntities: false,
      parseTagValue: false,
      trimValues: true,
    });
    const parsed = parser.parse(xml) as Record<string, unknown>;
    const feedback = (parsed.feedback ?? parsed['feedback']) as
      Record<string, unknown> | undefined;
    if (!feedback) {
      throw new UnsafeDmarcReportError(
        'Invalid DMARC XML structure: feedback root is missing.',
      );
    }

    const metadata = this.asObject(feedback.report_metadata) ?? feedback;
    const orgName = this.requiredText(metadata.org_name, 'organization name');
    const reportId = this.requiredText(metadata.report_id, 'report ID');
    const range = this.asObject(metadata.date_range);
    const begin = Number(range?.begin);
    const end = Number(range?.end);
    if (!Number.isFinite(begin) || !Number.isFinite(end) || end < begin) {
      throw new UnsafeDmarcReportError('Invalid DMARC report date range.');
    }

    const policy = this.asObject(feedback.policy_published);
    if (!policy) {
      throw new UnsafeDmarcReportError(
        'Invalid DMARC XML structure: policy_published is missing.',
      );
    }
    const policyDomain = this.requiredText(
      policy.domain,
      'published policy domain',
    );
    const policyValue = this.requiredText(policy.p, 'published DMARC policy');
    if (!['none', 'quarantine', 'reject'].includes(policyValue.toLowerCase())) {
      throw new UnsafeDmarcReportError(
        'The published DMARC policy is invalid.',
      );
    }

    const rawRecords = this.asArray(feedback.record);
    if (rawRecords.length === 0) {
      throw new UnsafeDmarcReportError(
        'The DMARC report contains no result records.',
      );
    }

    if (rawRecords.length > MAX_RECORDS_PER_REPORT) {
      throw new UnsafeDmarcReportError(
        `The DMARC report exceeds the limit of ${MAX_RECORDS_PER_REPORT} records.`,
      );
    }
    const modes = {
      adkim: this.alignmentMode(policy.adkim),
      aspf: this.alignmentMode(policy.aspf),
    };
    const records = rawRecords.map((raw) =>
      this.parseRecord(raw as Record<string, unknown>, modes),
    );
    return {
      orgName,
      reportId,
      beginDate: new Date(begin * 1000),
      endDate: new Date(end * 1000),
      publishedPolicy: {
        ...policy,
        p: policyValue.toLowerCase(),
        domain: policyDomain,
      },
      headerFromDomain: policyDomain,
      records,
      xmlSha256: createHash('sha256').update(xmlBuffer).digest('hex'),
    };
  }

  /**
   * DMARC alignment rule (RFC 7489 section 3.1):
   *  - The receiver's \`policy_evaluated.spf/dkim\` values are the
   *    alignment-aware verdict and are AUTHORITATIVE for \`dmarcPass\`
   *    (dmarcPass = policy_evaluated.spf == pass OR policy_evaluated.dkim == pass).
   *    They are persisted in the existing spf_aligned / dkim_aligned columns.
   *  - We also compute alignment locally from identifiers.header_from versus the
   *    SPF/DKIM authenticated domains using the report's aspf/adkim modes
   *    (relaxed = organizational-domain match, the default; strict = exact match),
   *    only counting an identifier whose own result is PASS. This is exposed as
   *    spfAlignedLocal / dkimAlignedLocal for diagnostics and is NOT persisted.
   *  - When policy_evaluated omits a field, the local computation is the fallback.
   *  - A missing auth_results block never turns a receiver-verified pass into a fail.
   */
  private parseRecord(
    raw: Record<string, unknown>,
    modes: { adkim: AlignmentMode; aspf: AlignmentMode },
  ): ParsedDmarcRecord {
    const row = this.asObject(raw.row) ?? raw;
    const sourceIp = this.requiredText(row.source_ip, 'source IP');
    if (!isIP(sourceIp)) {
      throw new UnsafeDmarcReportError(
        'The DMARC report contains an invalid source IP.',
      );
    }
    const messageCount = Number(row.count);
    if (!Number.isInteger(messageCount) || messageCount < 1) {
      throw new UnsafeDmarcReportError(
        'The DMARC report contains an invalid message count.',
      );
    }
    const identifiers = this.asObject(raw.identifiers) ?? {};
    const headerFrom = this.requiredText(
      identifiers.header_from,
      'header From domain',
    ).toLowerCase();
    const envelopeFromValue =
      this.optionalText(identifiers.envelope_from)?.toLowerCase() ?? null;
    const policy = this.asObject(row.policy_evaluated) ?? {};
    const disposition = this.normalizeDisposition(
      this.optionalText(policy.disposition) ?? 'none',
    );
    const auth = this.asObject(raw.auth_results);
    const dkimList = auth ? this.asArray(auth.dkim) : [];
    const spfAuth = auth ? this.asObject(auth.spf) : null;

    const spfDomain =
      this.optionalText(spfAuth?.domain)?.toLowerCase() ?? envelopeFromValue;
    const spfResultFinal = this.normalizeAuth(
      this.optionalText(spfAuth?.result),
    );

    const dkimEntries = dkimList.map((item) => ({
      domain:
        this.optionalText(
          (item as Record<string, unknown>).domain,
        )?.toLowerCase() ?? null,
      result: this.normalizeAuth(
        this.optionalText((item as Record<string, unknown>).result),
      ),
    }));
    const dkimDomains = dkimEntries
      .map((e) => e.domain)
      .filter((v): v is string => Boolean(v));
    const dkimResult = dkimEntries.some((e) => e.result === 'PASS')
      ? 'PASS'
      : (dkimEntries[0]?.result ?? 'NONE');

    const spfAlignedLocal =
      spfResultFinal === 'PASS' &&
      domainsAligned(
        headerFrom,
        spfAuth ? this.optionalText(spfAuth.domain) : null,
        modes.aspf,
      );
    const dkimAlignedLocal = dkimEntries.some(
      (e) =>
        e.result === 'PASS' &&
        domainsAligned(headerFrom, e.domain, modes.adkim),
    );

    const policySpf = this.optionalText(policy.spf);
    const policyDkim = this.optionalText(policy.dkim);
    const spfAligned =
      policySpf !== null ? this.normalizeAlignment(policySpf) : spfAlignedLocal;
    const dkimAligned =
      policyDkim !== null
        ? this.normalizeAlignment(policyDkim)
        : dkimAlignedLocal;

    const dmarcPass = spfAligned || dkimAligned;
    // Only identifiers that actually authenticated may name a provider. The
    // envelope-from and failed DKIM signatures are attacker-controlled, so a
    // spoofer must not be able to borrow "Klaviyo" or "Shopify" through them.
    const evidenceDomains = [
      ...(spfResultFinal === 'PASS' ? [spfDomain] : []),
      ...dkimEntries.filter((e) => e.result === 'PASS').map((e) => e.domain),
    ].filter((v): v is string => Boolean(v));
    const providerHint = this.identifyProvider(evidenceDomains);

    return {
      sourceIp,
      messageCount,
      disposition,
      spfDomain,
      spfResult: spfResultFinal,
      spfAligned,
      spfAlignedLocal,
      dkimDomains,
      dkimResult,
      dkimAligned,
      dkimAlignedLocal,
      dmarcPass,
      envelopeFrom: envelopeFromValue,
      headerFrom,
      providerHint,
      reverseDns: null,
    };
  }

  private identifyProvider(domains: string[]): string | null {
    for (const domain of domains) {
      const match = SENDER_PLATFORMS.find((entry) =>
        entry.pattern.test(domain),
      );
      if (match) return match.platform;
    }
    return null;
  }

  private async readSafeZip(buffer: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      yauzl.fromBuffer(
        buffer,
        { lazyEntries: true, validateEntrySizes: true },
        (openError, zipFile) => {
          if (openError || !zipFile) {
            reject(new UnsafeDmarcReportError('Invalid ZIP report.'));
            return;
          }
          let entries = 0;
          let totalSize = 0;
          let settled = false;
          let reportEntry: { fileName: string; content: Buffer } | null = null;

          const fail = (err: Error) => {
            if (settled) return;
            settled = true;
            try {
              zipFile.close();
            } catch {
              // ignore close error
            }
            reject(err);
          };

          zipFile.on('error', (err: Error) => {
            const msg = err?.message?.toLowerCase() ?? '';
            if (
              msg.includes('relative path') ||
              msg.includes('absolute path')
            ) {
              fail(
                new UnsafeDmarcReportError(
                  'Path traversal is not allowed in ZIP reports.',
                ),
              );
              return;
            }
            fail(
              new UnsafeDmarcReportError('Invalid or corrupted ZIP report.'),
            );
          });
          zipFile.readEntry();
          zipFile.on('entry', (entry: yauzl.Entry) => {
            if (settled) return;
            entries += 1;
            if (entries > MAX_ZIP_ENTRIES) {
              fail(
                new UnsafeDmarcReportError(
                  'The ZIP contains too many entries.',
                ),
              );
              return;
            }
            if (
              entry.fileName.includes('../') ||
              entry.fileName.includes('..\\') ||
              entry.fileName.startsWith('/')
            ) {
              fail(
                new UnsafeDmarcReportError(
                  'Path traversal is not allowed in ZIP reports.',
                ),
              );
              return;
            }
            if (!/\.(xml|gz)$/i.test(entry.fileName)) {
              zipFile.readEntry();
              return;
            }
            if (reportEntry !== null) {
              fail(
                new UnsafeDmarcReportError(
                  'Upload one DMARC report per ZIP archive.',
                ),
              );
              return;
            }
            if (entry.uncompressedSize > MAX_DECOMPRESSED_BYTES) {
              fail(
                new UnsafeDmarcReportError(
                  'A ZIP entry exceeds the decompressed size limit.',
                ),
              );
              return;
            }
            totalSize += entry.uncompressedSize;
            if (totalSize > MAX_DECOMPRESSED_BYTES) {
              fail(
                new UnsafeDmarcReportError(
                  'The ZIP decompressed size exceeds the limit.',
                ),
              );
              return;
            }
            zipFile.openReadStream(entry, (streamError, stream) => {
              if (streamError || !stream) {
                fail(
                  new UnsafeDmarcReportError(
                    'Unable to read ZIP report entry.',
                  ),
                );
                return;
              }
              const chunks: Buffer[] = [];
              let size = 0;
              stream.on('data', (chunk: Buffer) => {
                size += chunk.byteLength;
                if (size > MAX_DECOMPRESSED_BYTES) {
                  stream.destroy();
                  fail(
                    new UnsafeDmarcReportError(
                      'The ZIP decompressed size exceeds the limit.',
                    ),
                  );
                  return;
                }
                chunks.push(chunk);
              });
              stream.on('error', () => {
                fail(
                  new UnsafeDmarcReportError(
                    'Invalid or corrupted ZIP report entry.',
                  ),
                );
              });
              stream.on('end', () => {
                if (settled) return;
                reportEntry = {
                  fileName: entry.fileName,
                  content: Buffer.concat(chunks),
                };
                zipFile.readEntry();
              });
            });
          });
          zipFile.on('end', () => {
            if (settled) return;
            if (!reportEntry) {
              fail(
                new UnsafeDmarcReportError(
                  'The ZIP contains no XML or GZIP DMARC report.',
                ),
              );
              return;
            }
            settled = true;
            void this.extractXmlBuffer(
              reportEntry.content,
              reportEntry.fileName,
            )
              .then((extracted) => resolve(extracted.xmlBuffer))
              .catch(reject);
          });
        },
      );
    });
  }

  private asObject(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private asArray(value: unknown): unknown[] {
    return Array.isArray(value)
      ? value
      : value === undefined || value === null
        ? []
        : [value];
  }

  private requiredText(value: unknown, label: string): string {
    const text = this.optionalText(value);
    if (!text)
      throw new UnsafeDmarcReportError(
        `Invalid DMARC XML metadata: ${label} is missing.`,
      );
    return text;
  }

  private optionalText(value: unknown): string | null {
    if (typeof value === 'string') return value.trim() || null;
    if (typeof value === 'number') return String(value);
    return null;
  }

  private normalizeDisposition(
    value: string,
  ): 'NONE' | 'QUARANTINE' | 'REJECT' {
    const normalized = value.trim().toUpperCase();
    return normalized === 'QUARANTINE' || normalized === 'REJECT'
      ? normalized
      : 'NONE';
  }

  private normalizeAuth(value: string | null): ParsedDmarcRecord['spfResult'] {
    const normalized = (value ?? 'none').trim().toUpperCase();
    return [
      'PASS',
      'FAIL',
      'NEUTRAL',
      'TEMPERROR',
      'PERMERROR',
      'NONE',
    ].includes(normalized)
      ? (normalized as ParsedDmarcRecord['spfResult'])
      : 'NONE';
  }

  /** adkim/aspf: "s" = strict, anything else (incl. missing) = relaxed (RFC 7489 default). */
  private alignmentMode(value: unknown): AlignmentMode {
    return this.optionalText(value)?.toLowerCase() === 's'
      ? 'strict'
      : 'relaxed';
  }

  private normalizeAlignment(value: string): boolean {
    return value.trim().toLowerCase() === 'pass';
  }
}
