import { Injectable, NotFoundException } from '@nestjs/common';
import { confidenceFor, groupSenderRecords } from '../domain/sender-grouping';
import { recommendSenderAction } from '../domain/sender-identification';
import { DmarcReportRepository } from '../infrastructure/dmarc-report.repository';
import { DmarcSenderRepository } from '../infrastructure/dmarc-sender.repository';
import { DmarcAccessService } from './dmarc-access.service';
import { DmarcReadinessService } from './dmarc-readiness.service';

/** Sending sources seen in reports, and the owner's approve/block/ignore decisions about them. */
@Injectable()
export class DmarcSendersService {
  constructor(
    private readonly reports: DmarcReportRepository,
    private readonly senders: DmarcSenderRepository,
    private readonly access: DmarcAccessService,
    private readonly readiness: DmarcReadinessService,
  ) {}

  /** Rebuilds the per-domain sender aggregates (serialised per domain in the repository). */
  async aggregateSenders(domainId: string): Promise<void> {
    await this.senders.rebuildAggregates(domainId);
  }

  async listSenders(domainId: string, userId: string) {
    await this.access.assertDomain(domainId, userId);
    const senders = await this.senders.listWithDecisionsOrdered(domainId);
    const records = await this.reports.findRecordsForDomain(domainId);
    const detail = groupSenderRecords(records);
    return senders.map((sender) => {
      const status = sender.dmarc_sender_decisions?.status ?? 'UNREVIEWED';
      const group = sender.provider_key
        ? detail.get(sender.provider_key)
        : undefined;
      const stats = {
        total: group?.total ?? sender.total_messages,
        failing: group?.failing ?? sender.failing_messages,
        spfAligned: group?.spfAligned ?? 0,
        dkimAligned: group?.dkimAligned ?? 0,
      };
      return {
        id: sender.id,
        providerName: sender.provider_name,
        sourceIps: sender.source_ips,
        reverseDns: group ? [...group.hostnames].slice(0, 5) : [],
        messageCount: sender.total_messages,
        passingMessages: sender.passing_messages,
        failingMessages: sender.failing_messages,
        classification: sender.classification,
        spfPassCount: sender.spf_pass_count,
        dkimPassCount: sender.dkim_pass_count,
        dmarcPassCount: sender.dmarc_pass_count,
        spfAlignedCount: stats.spfAligned,
        dkimAlignedCount: stats.dkimAligned,
        receiverDecisions: group?.dispositions ?? {
          NONE: 0,
          QUARANTINE: 0,
          REJECT: 0,
        },
        evidence: sender.evidence,
        status,
        // Blocked (spoofing) senders must never be counted as legitimate.
        countsAsLegitimate: status !== 'BLOCKED',
        recommendation: recommendSenderAction({
          name: sender.provider_name,
          confidence: confidenceFor(sender.classification),
          status,
          totalMessages: stats.total,
          failingMessages: stats.failing,
          spfAlignedMessages: stats.spfAligned,
          dkimAlignedMessages: stats.dkimAligned,
        }),
        lastSeenAt: group?.lastSeen ?? sender.last_seen_at,
      };
    });
  }

  async updateSenderDecision(
    domainId: string,
    senderId: string,
    userId: string,
    status: 'APPROVED' | 'BLOCKED' | 'IGNORED' | 'UNREVIEWED',
    reason?: string,
  ) {
    await this.access.assertDomain(domainId, userId, true);
    const sender = await this.senders.findInDomain(senderId, domainId);
    if (!sender) throw new NotFoundException('Sender not found.');
    await this.senders.upsertDecision({
      domainId,
      senderId,
      userId,
      status,
      reason: reason ?? null,
    });
    await this.readiness.recalculateReadiness(domainId, {
      persistSnapshot: true,
    });
    return { senderId, status };
  }
}
