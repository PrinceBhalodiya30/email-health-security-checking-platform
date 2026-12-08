import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { dmarc_source_classification, Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { DomainVerificationService } from '../../domains/application/domain-verification.service';
import {
  DmarcInboundAdapter,
  NormalizedInboundDmarcMessage,
} from '../infrastructure/dmarc-inbound.adapter';
import { DmarcSourceAnalysisService } from './dmarc-source-analysis.service';
import {
  DmarcXmlParserService,
  MAX_COMPRESSED_DMARC_BYTES,
  MAX_UNCOMPRESSED_DMARC_BYTES,
  ParsedDmarcReport,
} from './dmarc-xml-parser.service';

const DEFAULT_PAGINATION = { page: 1, limit: 20 } as const;

@Injectable()
export class DmarcService {
  private readonly logger = new Logger(DmarcService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly xmlParser: DmarcXmlParserService,
    private readonly domainVerification: DomainVerificationService,
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly sourceAnalysis?: DmarcSourceAnalysisService,
    @Optional() private readonly inboundAdapter?: DmarcInboundAdapter,
  ) {}

  async getSetup(userId: string, domainId: string) {
    const domainRow = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        user_id: userId,
        deleted_at: null,
      },
    });
    if (!domainRow) {
      throw new NotFoundException('Managed domain not found.');
    }

    const reportingDomain =
      this.configService
        ?.get<string>('DMARC_REPORTING_DOMAIN', '')
        .trim()
        .toLowerCase() ?? '';
    const inboundConfigured = this.inboundAdapter?.isConfigured() ?? false;
    const inboundProvider = this.inboundAdapter?.providerName ?? 'none';

    const ruaAddress =
      reportingDomain.length > 0
        ? `dmarc+${domainRow.dmarc_rua_token}@${reportingDomain}`
        : null;
    const ruaValue = ruaAddress ? `mailto:${ruaAddress}` : null;

    return {
      domainId: domainRow.id,
      domain: domainRow.name,
      isVerified: domainRow.verified_at !== null,
      ruaAddress,
      ruaValue,
      suggestedDmarcRecord: ruaValue
        ? `v=DMARC1; p=none; rua=${ruaValue}; fo=1`
        : null,
      rotatedAt: domainRow.dmarc_rua_rotated_at?.toISOString() ?? null,
      inboundConfigured,
      inboundProvider,
      operationalStatus: inboundConfigured
        ? ('OPERATIONAL' as const)
        : ('NOT_CONFIGURED' as const),
      statusNote: inboundConfigured
        ? 'Inbound DMARC aggregate report reception is configured.'
        : 'Inbound email infrastructure (DMARC_REPORTING_DOMAIN / DMARC_INBOUND_PROVIDER / DMARC_INBOUND_WEBHOOK_SECRET) is not configured. Automatic DMARC report reception is not operational.',
    };
  }

  async rotateReportingAddress(domainId: string, userId: string) {
    await this.domainVerification.assertDomainVerified(domainId, userId);

    const newToken = randomUUID().replaceAll('-', '');
    const now = new Date();

    await this.prisma.domains.update({
      where: { id: domainId },
      data: {
        dmarc_rua_token: newToken,
        dmarc_rua_rotated_at: now,
      },
    });

    await this.prisma.audit_logs.create({
      data: {
        actor_user_id: userId,
        action: 'dmarc.rua_token_rotated',
        entity_type: 'domain',
        entity_id: domainId,
      },
    });

    return this.getSetup(userId, domainId);
  }

  async ingestReport(input: {
    domainId: string;
    userId: string;
    payload: Buffer;
    isGzip: boolean;
    filenameOrMime?: string;
  }) {
    await this.domainVerification.assertDomainVerified(
      input.domainId,
      input.userId,
    );

    const domainRow = await this.prisma.domains.findFirst({
      where: {
        id: input.domainId,
        user_id: input.userId,
        deleted_at: null,
      },
    });
    if (!domainRow) {
      throw new NotFoundException('Managed domain not found.');
    }

    const maxCompressed =
      this.configService?.get<number>(
        'DMARC_MAX_ATTACHMENT_BYTES',
        MAX_COMPRESSED_DMARC_BYTES,
      ) ?? MAX_COMPRESSED_DMARC_BYTES;
    const maxUncompressed =
      this.configService?.get<number>(
        'DMARC_MAX_UNCOMPRESSED_BYTES',
        MAX_UNCOMPRESSED_DMARC_BYTES,
      ) ?? MAX_UNCOMPRESSED_DMARC_BYTES;

    const parsed = input.filenameOrMime
      ? this.xmlParser.parseAttachment(
          input.payload,
          input.filenameOrMime,
          maxCompressed,
          maxUncompressed,
        )
      : this.xmlParser.parseBuffer(
          input.payload,
          input.isGzip,
          maxCompressed,
          maxUncompressed,
        );

    return this.persistParsedReport({
      domainRow: {
        id: domainRow.id,
        name: domainRow.name,
        userId: input.userId,
      },
      parsed,
      actorUserId: input.userId,
    });
  }

  async ingestInboundWebhook(input: {
    signatureHeader: string | undefined;
    rawBody: string;
    message: NormalizedInboundDmarcMessage;
  }) {
    if (!this.inboundAdapter?.isConfigured()) {
      throw new ServiceUnavailableException(
        'DMARC inbound email integration is not configured.',
      );
    }

    if (
      !this.inboundAdapter.verifyWebhookSignature(
        input.signatureHeader,
        input.rawBody,
      )
    ) {
      throw new ForbiddenException('Invalid inbound DMARC webhook signature.');
    }

    const token = this.inboundAdapter.extractTokenFromRecipient(
      input.message.recipient,
    );
    if (!token) {
      await this.recordIngestion({
        domainId: null,
        provider: this.inboundAdapter.providerName,
        recipientAddress: input.message.recipient,
        status: 'REJECTED',
        attachmentCount: input.message.attachments.length,
        error: 'Invalid or unrecognized DMARC recipient token.',
      });
      throw new BadRequestException('Invalid DMARC reporting recipient.');
    }

    const domainRow = await this.prisma.domains.findFirst({
      where: {
        dmarc_rua_token: token,
        deleted_at: null,
        verified_at: { not: null },
      },
    });

    if (!domainRow) {
      await this.recordIngestion({
        domainId: null,
        provider: this.inboundAdapter.providerName,
        recipientAddress: input.message.recipient,
        status: 'REJECTED',
        attachmentCount: input.message.attachments.length,
        error: 'No verified domain matches the DMARC recipient token.',
      });
      throw new NotFoundException(
        'No verified domain matches the DMARC recipient.',
      );
    }

    const maxCompressed =
      this.configService?.get<number>(
        'DMARC_MAX_ATTACHMENT_BYTES',
        MAX_COMPRESSED_DMARC_BYTES,
      ) ?? MAX_COMPRESSED_DMARC_BYTES;
    const maxUncompressed =
      this.configService?.get<number>(
        'DMARC_MAX_UNCOMPRESSED_BYTES',
        MAX_UNCOMPRESSED_DMARC_BYTES,
      ) ?? MAX_UNCOMPRESSED_DMARC_BYTES;

    const parsedReports = input.message.attachments.map((att) => {
      const buf = Buffer.from(att.contentBase64, 'base64');
      return this.xmlParser.parseAttachment(
        buf,
        att.filename || att.contentType,
        maxCompressed,
        maxUncompressed,
      );
    });

    const ingestedResults = await Promise.all(
      parsedReports.map((parsed) =>
        this.persistParsedReport({
          domainRow: {
            id: domainRow.id,
            name: domainRow.name,
            userId: domainRow.user_id,
          },
          parsed,
          actorUserId: null,
        }),
      ),
    );
    const ingestedReportIds = ingestedResults.map((res) => res.id);

    await this.recordIngestion({
      domainId: domainRow.id,
      provider: this.inboundAdapter.providerName,
      recipientAddress: input.message.recipient,
      status: 'PROCESSED',
      attachmentCount: input.message.attachments.length,
      error: null,
    });

    return {
      accepted: true,
      domainId: domainRow.id,
      ingestedReportIds,
    };
  }

  private async persistParsedReport(input: {
    domainRow: { id: string; name: string; userId: string | null };
    parsed: ParsedDmarcReport;
    actorUserId: string | null;
  }) {
    const { domainRow, parsed } = input;
    if (parsed.domain.toLowerCase() !== domainRow.name.toLowerCase()) {
      throw new BadRequestException(
        `Report domain (${parsed.domain}) does not match target managed domain (${domainRow.name}).`,
      );
    }

    const existing = await this.prisma.dmarc_reports.findFirst({
      where: {
        domain: domainRow.name,
        org_name: parsed.orgName,
        report_id: parsed.reportId,
      },
    });
    if (existing) {
      throw new ConflictException(
        'Duplicate DMARC report: this report_id from this reporting organisation was already ingested.',
      );
    }

    const totalCount = parsed.records.reduce((acc, r) => acc + r.count, 0);
    const alignedCount = parsed.records
      .filter((r) => r.dkimAligned || r.spfAligned)
      .reduce((acc, r) => acc + r.count, 0);
    const failedCount = totalCount - alignedCount;
    const now = new Date();

    const created = await this.prisma.$transaction(async (tx) => {
      const report = await tx.dmarc_reports.create({
        data: {
          domain_id: domainRow.id,
          domain: domainRow.name,
          org_name: parsed.orgName,
          report_id: parsed.reportId,
          date_begin: parsed.dateBegin,
          date_end: parsed.dateEnd,
          policy: parsed.policy,
          record_count: totalCount,
          aligned_count: alignedCount,
          failed_count: failedCount,
          raw_xml: null,
          raw_purged_at: now,
          processed_at: now,
        },
      });

      if (parsed.records.length > 0) {
        await tx.dmarc_report_records.createMany({
          data: parsed.records.map((r) => ({
            dmarc_report_id: report.id,
            source_ip: r.sourceIp,
            count: r.count,
            disposition: r.disposition,
            dkim_aligned: r.dkimAligned,
            spf_aligned: r.spfAligned,
            dkim_result: r.dkimResult,
            spf_result: r.spfResult,
            dkim_domain: r.dkimDomain,
            dkim_selector: r.dkimSelector,
            spf_domain: r.spfDomain,
            header_from: r.headerFrom,
            envelope_from: r.envelopeFrom,
            is_suspicious: !r.dkimAligned && !r.spfAligned,
          })),
        });
      }

      await tx.audit_logs.create({
        data: {
          actor_user_id: input.actorUserId,
          action: 'dmarc.report_ingested',
          entity_type: 'dmarc_report',
          entity_id: report.id,
          after: {
            domain: domainRow.name,
            orgName: parsed.orgName,
            reportId: parsed.reportId,
            totalCount,
          },
        },
      });

      return report;
    });

    if (this.sourceAnalysis) {
      try {
        await this.sourceAnalysis.analyzeReportSources({
          domainId: domainRow.id,
          userId: domainRow.userId,
          domainName: domainRow.name,
          dmarcReportId: created.id,
          records: parsed.records,
        });
      } catch (error) {
        this.logger.warn(
          `DMARC source analysis failed for report=${created.id} domain=${domainRow.name}: ${
            error instanceof Error ? error.message : 'unknown'
          }`,
        );
      }
    }

    return {
      id: created.id,
      domain: created.domain,
      orgName: created.org_name,
      reportId: created.report_id,
      recordCount: created.record_count,
      alignedCount: created.aligned_count,
      failedCount: created.failed_count,
    };
  }

  private async recordIngestion(input: {
    domainId: string | null;
    provider: string;
    recipientAddress: string;
    status: string;
    attachmentCount: number;
    error: string | null;
  }) {
    if (!this.prisma.dmarc_report_ingestions) {
      return;
    }
    await this.prisma.dmarc_report_ingestions.create({
      data: {
        domain_id: input.domainId,
        provider: input.provider,
        recipient_address: input.recipientAddress,
        status: input.status,
        attachment_count: input.attachmentCount,
        error: input.error,
        processed_at: new Date(),
      },
    });
  }

  async listReports(
    userId: string,
    domainId: string,
    { page, limit }: { page: number; limit: number } = DEFAULT_PAGINATION,
  ) {
    const domainRow = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        user_id: userId,
        deleted_at: null,
      },
    });
    if (!domainRow) {
      throw new NotFoundException('Managed domain not found.');
    }

    const where = { domain_id: domainRow.id };
    const [rows, total] = await Promise.all([
      this.prisma.dmarc_reports.findMany({
        where,
        orderBy: { date_begin: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.dmarc_reports.count({ where }),
    ]);

    return {
      items: rows.map((r) => ({
        id: r.id,
        domain: r.domain,
        orgName: r.org_name,
        reportId: r.report_id,
        dateBegin: r.date_begin.toISOString(),
        dateEnd: r.date_end.toISOString(),
        policy: r.policy,
        recordCount: r.record_count,
        alignedCount: r.aligned_count,
        failedCount: r.failed_count,
        processedAt: r.processed_at.toISOString(),
      })),
      total,
      page,
      limit,
    };
  }

  async listSources(
    userId: string,
    domainId: string,
    { page, limit }: { page: number; limit: number } = DEFAULT_PAGINATION,
  ) {
    const domainRow = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        user_id: userId,
        deleted_at: null,
      },
    });
    if (!domainRow) {
      throw new NotFoundException('Managed domain not found.');
    }

    const where = { domain_id: domainRow.id };
    const [rows, total] = await Promise.all([
      this.prisma.dmarc_sending_sources.findMany({
        where,
        orderBy: { total_messages: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.dmarc_sending_sources.count({ where }),
    ]);

    return {
      items: rows.map((s) => ({
        id: s.id,
        sourceIp: s.source_ip,
        classification: s.classification,
        totalMessages: s.total_messages,
        spfPassCount: s.spf_pass_count,
        dkimPassCount: s.dkim_pass_count,
        dmarcAlignedCount: s.dmarc_aligned_count,
        failedCount: s.failed_count,
        firstSeenAt: s.first_seen_at.toISOString(),
        lastSeenAt: s.last_seen_at.toISOString(),
        evidence: s.evidence,
      })),
      total,
      page,
      limit,
    };
  }

  async getSummary(
    userId: string,
    domainId: string,
    { page, limit }: { page: number; limit: number } = DEFAULT_PAGINATION,
  ) {
    const domainRow = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        user_id: userId,
        deleted_at: null,
      },
    });
    if (!domainRow) {
      throw new NotFoundException('Managed domain not found.');
    }

    const summaryWindowDays = 90;
    const windowStart = new Date(
      Date.now() - summaryWindowDays * 24 * 3600 * 1000,
    );
    const reports = await this.prisma.dmarc_reports.findMany({
      where: {
        domain_id: domainRow.id,
        date_begin: { gte: windowStart },
      },
      orderBy: { date_begin: 'desc' },
      include: { dmarc_report_records: true },
    });

    const totalMessages = reports.reduce((acc, r) => acc + r.record_count, 0);
    const alignedMessages = reports.reduce(
      (acc, r) => acc + r.aligned_count,
      0,
    );
    const failedMessages = reports.reduce((acc, r) => acc + r.failed_count, 0);

    const dispositions = { NONE: 0, QUARANTINE: 0, REJECT: 0 };
    const ipTotals = new Map<
      string,
      { sourceIp: string; count: number; unalignedCount: number }
    >();

    for (const rep of reports) {
      for (const rec of rep.dmarc_report_records) {
        dispositions[rec.disposition] += rec.count;
        const entry = ipTotals.get(rec.source_ip) ?? {
          sourceIp: rec.source_ip,
          count: 0,
          unalignedCount: 0,
        };
        entry.count += rec.count;
        if (!rec.dkim_aligned && !rec.spf_aligned) {
          entry.unalignedCount += rec.count;
        }
        ipTotals.set(rec.source_ip, entry);
      }
    }

    const fullSorted = [...ipTotals.values()].sort((a, b) => b.count - a.count);
    const sources = {
      items: fullSorted
        .slice((page - 1) * limit, (page - 1) * limit + limit)
        .map((s) => ({
          ...s,
          requiresInvestigation: s.unalignedCount > 0,
        })),
      total: fullSorted.length,
      page,
      limit,
    };

    return {
      domainId: domainRow.id,
      domain: domainRow.name,
      reportCount: reports.length,
      totalMessages,
      alignedMessages,
      failedMessages,
      alignmentRatePercent:
        totalMessages > 0
          ? Math.round((alignedMessages / totalMessages) * 100)
          : null,
      dispositions,
      sources,
      limitation:
        'DMARC aggregate statistics reflect only reports submitted by participating receiving providers. Unaligned or unfamiliar source IPs are signals for investigation, not proof of malicious intent.',
    };
  }

  async deleteReport(userId: string, domainId: string, reportId: string) {
    const domainRow = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        user_id: userId,
        deleted_at: null,
      },
      select: { id: true, name: true },
    });
    if (!domainRow) {
      throw new NotFoundException('Managed domain not found.');
    }

    return this.prisma.$transaction(async (tx) => {
      const report = await tx.dmarc_reports.findFirst({
        where: { id: reportId, domain_id: domainRow.id },
        select: { id: true, report_id: true, org_name: true },
      });
      if (!report) {
        throw new NotFoundException('DMARC report not found.');
      }

      await tx.dmarc_reports.delete({
        where: { id: report.id },
      });

      await tx.audit_logs.create({
        data: {
          actor_user_id: userId,
          action: 'dmarc.report.deleted',
          entity_type: 'dmarc_report',
          entity_id: report.id,
          before: {
            domainId: domainRow.id,
            domain: domainRow.name,
            reportId: report.report_id,
            orgName: report.org_name,
          } as Prisma.InputJsonValue,
        },
      });

      return { id: report.id, deleted: true };
    });
  }

  async updateSourceClassification(
    userId: string,
    domainId: string,
    sourceId: string,
    classification: dmarc_source_classification,
  ) {
    const domainRow = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        user_id: userId,
        deleted_at: null,
      },
      select: { id: true, name: true },
    });
    if (!domainRow) {
      throw new NotFoundException('Managed domain not found.');
    }

    return this.prisma.$transaction(async (tx) => {
      const source = await tx.dmarc_sending_sources.findFirst({
        where: { id: sourceId, domain_id: domainRow.id },
        select: { id: true, source_ip: true, classification: true },
      });
      if (!source) {
        throw new NotFoundException('DMARC sending source not found.');
      }

      const updated = await tx.dmarc_sending_sources.update({
        where: { id: source.id },
        data: { classification },
        select: { id: true, source_ip: true, classification: true },
      });

      await tx.audit_logs.create({
        data: {
          actor_user_id: userId,
          action: 'dmarc.source.reclassified',
          entity_type: 'dmarc_sending_source',
          entity_id: source.id,
          before: {
            domainId: domainRow.id,
            domain: domainRow.name,
            sourceIp: source.source_ip,
            classification: source.classification,
          } as Prisma.InputJsonValue,
          after: {
            classification,
          } as Prisma.InputJsonValue,
        },
      });

      return {
        id: updated.id,
        sourceIp: updated.source_ip,
        classification: updated.classification,
      };
    });
  }
}
