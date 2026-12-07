import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { sha256Hex } from '../../auth/domain/auth.types';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { ParsedDmarcRecord } from './dmarc-xml-parser.service';

export type DmarcSourceClassification =
  | 'KNOWN_LEGITIMATE'
  | 'NEW_SOURCE'
  | 'AUTHENTICATION_FAILURE'
  | 'SUSPICIOUS_SOURCE'
  | 'UNCLASSIFIED';

export interface AnalyzedSourceSummary {
  sourceIp: string;
  classification: DmarcSourceClassification;
  totalMessages: number;
  failedCount: number;
  isNewSource: boolean;
}

@Injectable()
export class DmarcSourceAnalysisService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly notificationsService?: NotificationsService,
  ) {}

  classifySource(input: {
    totalMessages: number;
    spfPassCount: number;
    dkimPassCount: number;
    dmarcAlignedCount: number;
    failedCount: number;
    rejectOrQuarantineCount: number;
    isKnownService: boolean;
    isNewSource: boolean;
  }): DmarcSourceClassification {
    const {
      totalMessages,
      dmarcAlignedCount,
      failedCount,
      rejectOrQuarantineCount,
      isKnownService,
      isNewSource,
    } = input;

    if (totalMessages <= 0) {
      return 'UNCLASSIFIED';
    }

    const failRatio = failedCount / totalMessages;
    const alignedRatio = dmarcAlignedCount / totalMessages;

    if (isKnownService && alignedRatio >= 0.9) {
      return 'KNOWN_LEGITIMATE';
    }

    if (
      failRatio >= 0.8 &&
      (rejectOrQuarantineCount > 0 || totalMessages >= 10)
    ) {
      return 'SUSPICIOUS_SOURCE';
    }

    if (failedCount > 0) {
      return 'AUTHENTICATION_FAILURE';
    }

    if (alignedRatio >= 0.95 && !isNewSource) {
      return 'KNOWN_LEGITIMATE';
    }

    if (isNewSource) {
      return 'NEW_SOURCE';
    }

    return 'UNCLASSIFIED';
  }

  async analyzeReportSources(input: {
    domainId: string;
    organisationId: string;
    domainName: string;
    dmarcReportId: string;
    records: ParsedDmarcRecord[];
  }): Promise<AnalyzedSourceSummary[]> {
    if (!this.prisma.dmarc_sending_sources) {
      return [];
    }

    const byIp = new Map<
      string,
      {
        total: number;
        spfPass: number;
        dkimPass: number;
        aligned: number;
        failed: number;
        enforcedFail: number;
        sampleHeaderFrom: string | null;
      }
    >();

    for (const r of input.records) {
      const entry = byIp.get(r.sourceIp) ?? {
        total: 0,
        spfPass: 0,
        dkimPass: 0,
        aligned: 0,
        failed: 0,
        enforcedFail: 0,
        sampleHeaderFrom: r.headerFrom,
      };
      entry.total += r.count;
      if (r.spfAligned || r.spfResult?.toLowerCase() === 'pass') {
        entry.spfPass += r.count;
      }
      if (r.dkimAligned || r.dkimResult?.toLowerCase() === 'pass') {
        entry.dkimPass += r.count;
      }
      if (r.spfAligned || r.dkimAligned) {
        entry.aligned += r.count;
      } else {
        entry.failed += r.count;
        if (r.disposition === 'REJECT' || r.disposition === 'QUARANTINE') {
          entry.enforcedFail += r.count;
        }
      }
      byIp.set(r.sourceIp, entry);
    }

    const now = new Date();
    const results: AnalyzedSourceSummary[] = [];
    const createdAlertIds: string[] = [];

    for (const [sourceIp, stats] of byIp.entries()) {
      const existing = await this.prisma.dmarc_sending_sources.findUnique({
        where: {
          domain_id_source_ip: {
            domain_id: input.domainId,
            source_ip: sourceIp,
          },
        },
      });

      const isNewSource = !existing;
      const totalMessages = (existing?.total_messages ?? 0) + stats.total;
      const spfPassCount = (existing?.spf_pass_count ?? 0) + stats.spfPass;
      const dkimPassCount = (existing?.dkim_pass_count ?? 0) + stats.dkimPass;
      const dmarcAlignedCount =
        (existing?.dmarc_aligned_count ?? 0) + stats.aligned;
      const failedCount = (existing?.failed_count ?? 0) + stats.failed;

      const classification = this.classifySource({
        totalMessages,
        spfPassCount,
        dkimPassCount,
        dmarcAlignedCount,
        failedCount,
        rejectOrQuarantineCount: stats.enforcedFail,
        isKnownService: Boolean(existing?.sender_service_id),
        isNewSource,
      });

      const evidence = {
        lastReportId: input.dmarcReportId,
        lastReportMessages: stats.total,
        lastReportFailed: stats.failed,
        sampleHeaderFrom: stats.sampleHeaderFrom,
      };

      await this.prisma.dmarc_sending_sources.upsert({
        where: {
          domain_id_source_ip: {
            domain_id: input.domainId,
            source_ip: sourceIp,
          },
        },
        create: {
          domain_id: input.domainId,
          organisation_id: input.organisationId,
          source_ip: sourceIp,
          classification,
          total_messages: totalMessages,
          spf_pass_count: spfPassCount,
          dkim_pass_count: dkimPassCount,
          dmarc_aligned_count: dmarcAlignedCount,
          failed_count: failedCount,
          first_seen_at: now,
          last_seen_at: now,
          evidence: evidence,
        },
        update: {
          classification,
          total_messages: totalMessages,
          spf_pass_count: spfPassCount,
          dkim_pass_count: dkimPassCount,
          dmarc_aligned_count: dmarcAlignedCount,
          failed_count: failedCount,
          last_seen_at: now,
          updated_at: now,
          evidence: evidence,
        },
      });

      results.push({
        sourceIp,
        classification,
        totalMessages,
        failedCount,
        isNewSource,
      });

      const alertId = await this.maybeCreateDmarcAlert({
        domainId: input.domainId,
        organisationId: input.organisationId,
        domainName: input.domainName,
        dmarcReportId: input.dmarcReportId,
        sourceIp,
        classification,
        batchTotal: stats.total,
        batchFailed: stats.failed,
        totalFailed: failedCount,
        isNewSource,
        previousTotal: existing?.total_messages ?? 0,
      });
      if (alertId) {
        createdAlertIds.push(alertId);
      }
    }

    for (const alertId of createdAlertIds) {
      if (this.notificationsService) {
        await this.notificationsService.dispatchAlertNotifications(alertId);
      }
    }

    return results;
  }

  private async maybeCreateDmarcAlert(input: {
    domainId: string;
    organisationId: string;
    domainName: string;
    dmarcReportId: string;
    sourceIp: string;
    classification: DmarcSourceClassification;
    batchTotal: number;
    batchFailed: number;
    totalFailed: number;
    isNewSource: boolean;
    previousTotal: number;
  }): Promise<string | null> {
    if (!this.prisma.alerts) {
      return null;
    }

    let alertType:
      | 'SPOOFING_ATTEMPT'
      | 'NEW_SENDING_SOURCE'
      | 'SENDER_FAILING'
      | 'DMARC_VOLUME_ANOMALY'
      | null = null;
    let severity: 'LOW' | 'MEDIUM' | 'HIGH' = 'MEDIUM';
    let title = '';
    let body = '';

    if (input.classification === 'SUSPICIOUS_SOURCE' && input.batchFailed > 0) {
      alertType = 'SPOOFING_ATTEMPT';
      severity = input.batchFailed >= 50 ? 'HIGH' : 'MEDIUM';
      title = `Potential spoofing activity detected for ${input.domainName}`;
      body = `Your domain has received DMARC reports showing ${input.batchTotal} messages from ${input.sourceIp}, of which ${input.batchFailed} failed SPF and DKIM authentication. This could be an unauthorized sender, or an email provider you have not configured correctly.`;
    } else if (input.isNewSource && input.batchFailed > 0) {
      alertType = 'NEW_SENDING_SOURCE';
      severity = 'MEDIUM';
      title = `New unaligned sending source detected for ${input.domainName}`;
      body = `A newly observed sending IP (${input.sourceIp}) sent ${input.batchTotal} messages claiming to use ${input.domainName} with ${input.batchFailed} authentication failures.`;
    } else if (
      input.previousTotal >= 20 &&
      input.batchTotal >= Math.max(100, input.previousTotal * 3)
    ) {
      alertType = 'DMARC_VOLUME_ANOMALY';
      severity = 'MEDIUM';
      title = `Unusual sending volume spike for ${input.domainName}`;
      body = `Sending IP ${input.sourceIp} reported ${input.batchTotal} messages in a single DMARC report, significantly above its prior volume.`;
    } else if (input.batchFailed >= 10) {
      alertType = 'SENDER_FAILING';
      severity = 'MEDIUM';
      title = `Repeated email authentication failures for ${input.domainName}`;
      body = `Sending IP ${input.sourceIp} had ${input.batchFailed} SPF/DKIM failures (${input.totalFailed} cumulative failures).`;
    }

    if (!alertType) {
      return null;
    }

    const cooldownMinutes =
      this.configService?.get<number>('ALERT_COOLDOWN_MINUTES', 1440) ?? 1440;
    const now = new Date();
    const cooldownUntil = new Date(now.getTime() + cooldownMinutes * 60 * 1000);
    const dedupeKey = sha256Hex(
      `dmarc:${input.domainId}:${alertType}:${input.sourceIp}`,
    );

    const existing = await this.prisma.alerts.findUnique({
      where: { dedupe_key: dedupeKey },
    });
    if (
      existing &&
      (!existing.cooldown_until || existing.cooldown_until > now)
    ) {
      return null;
    }

    const recommendedAction =
      'Review the sending IP in your DMARC sources list. Confirm whether it belongs to a legitimate email service (and configure its SPF/DKIM records), or ensure DMARC enforcement (p=quarantine or p=reject) is enabled.';

    const payload = {
      sourceIp: input.sourceIp,
      classification: input.classification,
      batchTotal: input.batchTotal,
      batchFailed: input.batchFailed,
      totalFailed: input.totalFailed,
    };

    const alert = existing
      ? await this.prisma.alerts.update({
          where: { id: existing.id },
          data: {
            lifecycle_status: 'OPEN',
            status: 'PENDING',
            title,
            body,
            recommended_action: recommendedAction,
            related_dmarc_report_id: input.dmarcReportId,
            cooldown_until: cooldownUntil,
            payload: payload,
          },
        })
      : await this.prisma.alerts.create({
          data: {
            organisation_id: input.organisationId,
            domain_id: input.domainId,
            category: 'DMARC',
            type: alertType,
            severity,
            lifecycle_status: 'OPEN',
            title,
            body,
            recommended_action: recommendedAction,
            related_dmarc_report_id: input.dmarcReportId,
            cooldown_until: cooldownUntil,
            payload: payload,
            dedupe_key: dedupeKey,
          },
        });

    return alert.id;
  }
}
