import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import type { ParsedDmarcReport } from '../domain/parsed-dmarc-report';
import { isUniqueConstraintViolation } from './dmarc-import.repository';

/** Fields grouping needs from `dmarc_report_records`, joined to the report's end date. */
export const SENDER_RECORD_SELECT = {
  provider_hint: true,
  source_ip: true,
  reverse_dns: true,
  message_count: true,
  dmarc_pass: true,
  spf_result: true,
  dkim_result: true,
  spf_domain: true,
  dkim_domains: true,
  spf_aligned: true,
  dkim_aligned: true,
  disposition: true,
  dmarc_reports: { select: { end_date: true } },
} satisfies Prisma.dmarc_report_recordsSelect;

/** Parsed aggregate reports (`dmarc_reports`) and their per-source records. */
@Injectable()
export class DmarcReportRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByImportId(importId: string) {
    return this.prisma.dmarc_reports.findUnique({
      where: { import_id: importId },
      select: { id: true, begin_date: true, end_date: true },
    });
  }

  findRecordsForReport(reportId: string) {
    return this.prisma.dmarc_report_records.findMany({
      where: { report_id: reportId },
      select: {
        provider_hint: true,
        source_ip: true,
        reverse_dns: true,
        message_count: true,
        dmarc_pass: true,
        spf_result: true,
        dkim_result: true,
        spf_domain: true,
        dkim_domains: true,
        spf_aligned: true,
        dkim_aligned: true,
        disposition: true,
      },
    });
  }

  findRecordsForDomain(domainId: string) {
    return this.prisma.dmarc_report_records.findMany({
      where: { domain_id: domainId },
      select: SENDER_RECORD_SELECT,
    });
  }

  /** Records from reports that ended on or after `since` (readiness looks at recent traffic only). */
  findRecentRecords(domainId: string, since: Date) {
    return this.prisma.dmarc_report_records.findMany({
      where: {
        domain_id: domainId,
        dmarc_reports: { end_date: { gte: since } },
      },
      select: {
        provider_hint: true,
        source_ip: true,
        message_count: true,
        dmarc_pass: true,
        spf_result: true,
        dkim_result: true,
        spf_domain: true,
        dkim_domains: true,
        reverse_dns: true,
        spf_aligned: true,
        dkim_aligned: true,
        disposition: true,
      },
    });
  }

  listWithRecords(domainId: string) {
    return this.prisma.dmarc_reports.findMany({
      where: { domain_id: domainId },
      orderBy: { begin_date: 'desc' },
      take: 100,
      include: { dmarc_report_records: true },
    });
  }

  findCoverageWindows(domainId: string) {
    return this.prisma.dmarc_reports.findMany({
      where: { domain_id: domainId },
      select: { begin_date: true, end_date: true },
      orderBy: { begin_date: 'asc' },
    });
  }

  findDuplicate(
    domainId: string,
    parsed: Pick<
      ParsedDmarcReport,
      'xmlSha256' | 'reportId' | 'beginDate' | 'endDate'
    >,
    excludeImportId: string,
  ) {
    return this.prisma.dmarc_reports.findFirst({
      where: {
        domain_id: domainId,
        import_id: { not: excludeImportId },
        OR: [
          { report_xml_sha256: parsed.xmlSha256 },
          {
            report_id: parsed.reportId,
            begin_date: parsed.beginDate,
            end_date: parsed.endDate,
          },
        ],
      },
      select: { id: true, import_id: true },
    });
  }

  /**
   * Stores a parsed report and its records atomically. Returns false when a
   * unique constraint says another import already stored this report.
   * `replaceExisting` swaps an old report for the re-parsed one in the same
   * transaction: if anything fails the existing data is left exactly as it was.
   */
  async persistParsed(
    importId: string,
    domainId: string,
    parsed: ParsedDmarcReport,
    ptrMap: Map<string, string | null>,
    options: { replaceExisting?: boolean } = {},
  ): Promise<boolean> {
    try {
      await this.prisma.$transaction(async (tx) => {
        if (options.replaceExisting) {
          await tx.dmarc_reports.deleteMany({ where: { import_id: importId } });
        }
        const report = await tx.dmarc_reports.create({
          data: {
            import_id: importId,
            domain_id: domainId,
            org_name: parsed.orgName,
            report_id: parsed.reportId,
            begin_date: parsed.beginDate,
            end_date: parsed.endDate,
            published_policy: parsed.publishedPolicy as Prisma.JsonObject,
            header_from_domain: parsed.headerFromDomain,
            report_xml_sha256: parsed.xmlSha256,
          },
        });
        await tx.dmarc_report_records.createMany({
          data: parsed.records.map((record) => {
            const ptr = ptrMap.get(record.sourceIp) ?? null;
            // Only the parser's authenticated-identifier hint is stored as the
            // provider. PTR is kept in reverse_dns and can only yield an
            // "unverified" label at grouping time (the IP owner controls PTR).
            const providerHint = record.providerHint;
            return {
              report_id: report.id,
              domain_id: domainId,
              source_ip: record.sourceIp,
              message_count: record.messageCount,
              disposition: record.disposition,
              spf_domain: record.spfDomain,
              spf_result: record.spfResult,
              spf_aligned: record.spfAligned,
              dkim_domains: record.dkimDomains,
              dkim_result: record.dkimResult,
              dkim_aligned: record.dkimAligned,
              dmarc_pass: record.dmarcPass,
              envelope_from: record.envelopeFrom,
              header_from: record.headerFrom,
              reverse_dns: ptr,
              provider_hint: providerHint,
            };
          }),
        });
      });
      return true;
    } catch (txError) {
      if (isUniqueConstraintViolation(txError)) return false;
      throw txError;
    }
  }
}
