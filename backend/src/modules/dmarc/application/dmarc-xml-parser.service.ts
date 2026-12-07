import { gunzipSync, inflateRawSync } from 'node:zlib';
import { BadRequestException, Injectable } from '@nestjs/common';
import { XMLParser } from 'fast-xml-parser';

export const MAX_COMPRESSED_DMARC_BYTES = 512 * 1024; // 512 KB
export const MAX_UNCOMPRESSED_DMARC_BYTES = 2 * 1024 * 1024; // 2 MB

export interface ParsedDmarcRecord {
  sourceIp: string;
  count: number;
  disposition: 'NONE' | 'QUARANTINE' | 'REJECT';
  dkimAligned: boolean;
  spfAligned: boolean;
  dkimResult: string | null;
  spfResult: string | null;
  dkimDomain: string | null;
  dkimSelector: string | null;
  spfDomain: string | null;
  headerFrom: string | null;
  envelopeFrom: string | null;
  overrideReasons?: Array<{ type: string; comment: string | null }>;
}

export interface ParsedDmarcReport {
  orgName: string;
  reportId: string;
  dateBegin: Date;
  dateEnd: Date;
  domain: string;
  policy: {
    p: string | null;
    sp: string | null;
    adkim: string | null;
    aspf: string | null;
    pct: number | null;
  };
  records: ParsedDmarcRecord[];
}

@Injectable()
export class DmarcXmlParserService {
  private readonly parser = new XMLParser({
    ignoreAttributes: false,
    processEntities: false,
    allowBooleanAttributes: false,
    trimValues: true,
    isArray: (tagName: string) => tagName === 'record',
  });

  parseAttachment(
    rawBuffer: Buffer,
    filenameOrMime: string,
    maxCompressedBytes = MAX_COMPRESSED_DMARC_BYTES,
    maxUncompressedBytes = MAX_UNCOMPRESSED_DMARC_BYTES,
  ): ParsedDmarcReport {
    const lower = filenameOrMime.toLowerCase();
    if (lower.endsWith('.zip') || lower.includes('application/zip')) {
      const xmlBuf = this.extractSingleXmlFromZip(
        rawBuffer,
        maxCompressedBytes,
        maxUncompressedBytes,
      );
      return this.parseXmlText(xmlBuf.toString('utf8'));
    }
    if (
      lower.endsWith('.gz') ||
      lower.includes('gzip') ||
      lower.endsWith('.xml.gz')
    ) {
      return this.parseBuffer(
        rawBuffer,
        true,
        maxCompressedBytes,
        maxUncompressedBytes,
      );
    }
    if (lower.endsWith('.xml') || lower.includes('xml')) {
      return this.parseBuffer(
        rawBuffer,
        false,
        maxCompressedBytes,
        maxUncompressedBytes,
      );
    }
    throw new BadRequestException(
      `Unsupported DMARC attachment type: ${filenameOrMime}`,
    );
  }

  parseBuffer(
    rawBuffer: Buffer,
    isGzip: boolean,
    maxCompressedBytes = MAX_COMPRESSED_DMARC_BYTES,
    maxUncompressedBytes = MAX_UNCOMPRESSED_DMARC_BYTES,
  ): ParsedDmarcReport {
    if (rawBuffer.length === 0) {
      throw new BadRequestException('DMARC report payload is empty.');
    }
    if (rawBuffer.length > maxCompressedBytes) {
      throw new BadRequestException(
        'DMARC report exceeds maximum allowed upload size.',
      );
    }

    let xmlText: string;
    if (isGzip) {
      try {
        const inflated = gunzipSync(rawBuffer, {
          maxOutputLength: maxUncompressedBytes,
        });
        xmlText = inflated.toString('utf8');
      } catch {
        throw new BadRequestException(
          'Invalid gzip DMARC archive or decompression limit exceeded.',
        );
      }
    } else {
      if (rawBuffer.length > maxUncompressedBytes) {
        throw new BadRequestException(
          'DMARC XML exceeds maximum allowed size.',
        );
      }
      xmlText = rawBuffer.toString('utf8');
    }

    return this.parseXmlText(xmlText);
  }

  private extractSingleXmlFromZip(
    zipBuffer: Buffer,
    maxCompressedBytes: number,
    maxUncompressedBytes: number,
  ): Buffer {
    if (zipBuffer.length === 0 || zipBuffer.length > maxCompressedBytes) {
      throw new BadRequestException(
        'ZIP DMARC attachment is empty or exceeds size limit.',
      );
    }
    // Local file header signature: 0x04034b50
    if (zipBuffer.length < 30 || zipBuffer.readUInt32LE(0) !== 0x04034b50) {
      throw new BadRequestException('Invalid ZIP DMARC archive.');
    }
    const flags = zipBuffer.readUInt16LE(6);
    if ((flags & 0x0001) !== 0) {
      throw new BadRequestException(
        'Encrypted ZIP archives are not supported.',
      );
    }
    const compressionMethod = zipBuffer.readUInt16LE(8);
    const compressedSize = zipBuffer.readUInt32LE(18);
    const uncompressedSize = zipBuffer.readUInt32LE(22);
    const fileNameLength = zipBuffer.readUInt16LE(26);
    const extraFieldLength = zipBuffer.readUInt16LE(28);
    const dataOffset = 30 + fileNameLength + extraFieldLength;

    if (
      uncompressedSize > maxUncompressedBytes ||
      dataOffset > zipBuffer.length
    ) {
      throw new BadRequestException(
        'ZIP DMARC entry exceeds maximum uncompressed size limit.',
      );
    }

    const entryName = zipBuffer
      .subarray(30, 30 + fileNameLength)
      .toString('utf8')
      .toLowerCase();
    if (!entryName.endsWith('.xml')) {
      throw new BadRequestException(
        'ZIP archive must contain an .xml DMARC report.',
      );
    }

    const endOffset =
      compressedSize > 0
        ? Math.min(zipBuffer.length, dataOffset + compressedSize)
        : zipBuffer.length;
    const compressedData = zipBuffer.subarray(dataOffset, endOffset);

    if (compressionMethod === 0) {
      if (compressedData.length > maxUncompressedBytes) {
        throw new BadRequestException('ZIP entry exceeds uncompressed limit.');
      }
      return compressedData;
    }
    if (compressionMethod === 8) {
      try {
        return inflateRawSync(compressedData, {
          maxOutputLength: maxUncompressedBytes,
        });
      } catch {
        throw new BadRequestException(
          'Invalid deflate ZIP DMARC entry or decompression bomb detected.',
        );
      }
    }
    throw new BadRequestException(
      `Unsupported ZIP compression method: ${compressionMethod}`,
    );
  }

  private parseXmlText(xmlText: string): ParsedDmarcReport {
    if (/<!DOCTYPE|<!ENTITY/i.test(xmlText)) {
      throw new BadRequestException(
        'XML DTD declarations and external entities are forbidden.',
      );
    }

    let doc: Record<string, unknown>;
    try {
      doc = this.parser.parse(xmlText) as Record<string, unknown>;
    } catch {
      throw new BadRequestException('Malformed DMARC XML document.');
    }

    const feedback = doc?.feedback as Record<string, unknown> | undefined;
    if (!feedback || typeof feedback !== 'object') {
      throw new BadRequestException('Missing <feedback> root element.');
    }

    const meta = feedback.report_metadata as
      Record<string, unknown> | undefined;
    const policyPublished = feedback.policy_published as
      Record<string, unknown> | undefined;

    const orgName = this.asNonEmptyString(meta?.org_name);
    const reportId = this.asNonEmptyString(meta?.report_id);
    const domain = this.asNonEmptyString(
      policyPublished?.domain,
    )?.toLowerCase();

    const dateRange = meta?.date_range as Record<string, unknown> | undefined;
    const beginSec = Number(dateRange?.begin);
    const endSec = Number(dateRange?.end);

    if (
      !orgName ||
      !reportId ||
      !domain ||
      !Number.isFinite(beginSec) ||
      !Number.isFinite(endSec) ||
      beginSec <= 0 ||
      endSec < beginSec
    ) {
      throw new BadRequestException(
        'Missing or invalid report_metadata or policy_published.domain.',
      );
    }

    const rawRecords = Array.isArray(feedback.record)
      ? (feedback.record as Array<Record<string, unknown>>)
      : [];

    const records: ParsedDmarcRecord[] = rawRecords.map((rec) =>
      this.parseRecord(rec),
    );

    return {
      orgName,
      reportId,
      dateBegin: new Date(beginSec * 1000),
      dateEnd: new Date(endSec * 1000),
      domain,
      policy: {
        p: this.asNonEmptyString(policyPublished?.p),
        sp: this.asNonEmptyString(policyPublished?.sp),
        adkim: this.asNonEmptyString(policyPublished?.adkim),
        aspf: this.asNonEmptyString(policyPublished?.aspf),
        pct:
          policyPublished?.pct !== undefined
            ? Number(policyPublished.pct)
            : null,
      },
      records,
    };
  }

  private parseRecord(rec: Record<string, unknown>): ParsedDmarcRecord {
    const row = rec.row as Record<string, unknown> | undefined;
    const policyEval = row?.policy_evaluated as
      Record<string, unknown> | undefined;
    const identifiers = rec.identifiers as Record<string, unknown> | undefined;
    const authResults = rec.auth_results as Record<string, unknown> | undefined;

    const sourceIp = this.asNonEmptyString(row?.source_ip);
    const count = Number(row?.count ?? 0);
    if (!sourceIp || !Number.isInteger(count) || count < 1) {
      throw new BadRequestException(
        'Invalid DMARC record: missing source_ip or positive count.',
      );
    }

    const rawDisp = (
      this.asNonEmptyString(policyEval?.disposition) ?? 'none'
    ).toUpperCase();
    let disposition: 'NONE' | 'QUARANTINE' | 'REJECT' = 'NONE';
    if (rawDisp === 'REJECT' || rawDisp === 'QUARANTINE') {
      disposition = rawDisp;
    }

    const dkimEval = (
      this.asNonEmptyString(policyEval?.dkim) ?? ''
    ).toLowerCase();
    const spfEval = (
      this.asNonEmptyString(policyEval?.spf) ?? ''
    ).toLowerCase();

    const dkimAuthArr = Array.isArray(authResults?.dkim)
      ? (authResults.dkim as Array<Record<string, unknown>>)
      : authResults?.dkim
        ? [authResults.dkim as Record<string, unknown>]
        : [];
    const spfAuthArr = Array.isArray(authResults?.spf)
      ? (authResults.spf as Array<Record<string, unknown>>)
      : authResults?.spf
        ? [authResults.spf as Record<string, unknown>]
        : [];
    const firstDkim = dkimAuthArr[0];
    const firstSpf = spfAuthArr[0];

    const rawReasons = Array.isArray(policyEval?.reason)
      ? (policyEval.reason as Array<Record<string, unknown>>)
      : policyEval?.reason
        ? [policyEval.reason as Record<string, unknown>]
        : [];
    const overrideReasons = rawReasons
      .map((r) => ({
        type: this.asNonEmptyString(r.type) ?? 'other',
        comment: this.asNonEmptyString(r.comment),
      }))
      .filter((r) => r.type.length > 0);

    return {
      sourceIp,
      count,
      disposition,
      dkimAligned: dkimEval === 'pass',
      spfAligned: spfEval === 'pass',
      dkimResult: this.asNonEmptyString(firstDkim?.result),
      spfResult: this.asNonEmptyString(firstSpf?.result),
      dkimDomain:
        this.asNonEmptyString(firstDkim?.domain)?.toLowerCase() ?? null,
      dkimSelector: this.asNonEmptyString(firstDkim?.selector),
      spfDomain: this.asNonEmptyString(firstSpf?.domain)?.toLowerCase() ?? null,
      headerFrom:
        this.asNonEmptyString(identifiers?.header_from)?.toLowerCase() ?? null,
      envelopeFrom:
        this.asNonEmptyString(identifiers?.envelope_from)?.toLowerCase() ??
        null,
      ...(overrideReasons.length > 0 ? { overrideReasons } : {}),
    };
  }

  private asNonEmptyString(value: unknown): string | null {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value);
    }
    return null;
  }
}
