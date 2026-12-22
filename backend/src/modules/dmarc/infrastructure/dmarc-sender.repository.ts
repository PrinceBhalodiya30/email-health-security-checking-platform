import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  classificationFor,
  groupSenderRecords,
} from '../domain/sender-grouping';
import { SENDER_RECORD_SELECT } from './dmarc-report.repository';

export type DmarcDecisionStatus =
  'APPROVED' | 'BLOCKED' | 'IGNORED' | 'UNREVIEWED';

/** `dmarc_senders` (derived aggregates) and `dmarc_sender_decisions` (owner choices). */
@Injectable()
export class DmarcSenderRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** For display: worst offenders first. */
  listWithDecisionsOrdered(domainId: string) {
    return this.prisma.dmarc_senders.findMany({
      where: { domain_id: domainId },
      include: { dmarc_sender_decisions: true },
      orderBy: [{ failing_messages: 'desc' }, { total_messages: 'desc' }],
    });
  }

  listWithDecisions(domainId: string) {
    return this.prisma.dmarc_senders.findMany({
      where: { domain_id: domainId },
      include: { dmarc_sender_decisions: true },
    });
  }

  listKeysWithStatus(domainId: string) {
    return this.prisma.dmarc_senders.findMany({
      where: { domain_id: domainId },
      select: {
        provider_key: true,
        dmarc_sender_decisions: { select: { status: true } },
      },
    });
  }

  findByProviderKeys(domainId: string, providerKeys: string[]) {
    return this.prisma.dmarc_senders.findMany({
      where: { domain_id: domainId, provider_key: { in: providerKeys } },
      select: {
        provider_key: true,
        passing_messages: true,
        dmarc_sender_decisions: { select: { status: true } },
      },
    });
  }

  findInDomain(senderId: string, domainId: string) {
    return this.prisma.dmarc_senders.findFirst({
      where: { id: senderId, domain_id: domainId },
    });
  }

  upsertDecision(input: {
    domainId: string;
    senderId: string;
    userId: string;
    status: DmarcDecisionStatus;
    reason: string | null;
  }) {
    return this.prisma.dmarc_sender_decisions.upsert({
      where: { sender_id: input.senderId },
      create: {
        domain_id: input.domainId,
        sender_id: input.senderId,
        user_id: input.userId,
        status: input.status,
        reason: input.reason,
      },
      update: {
        status: input.status,
        reason: input.reason,
        updated_at: new Date(),
      },
    });
  }

  countDecisions(domainId: string) {
    return this.prisma.dmarc_sender_decisions.count({
      where: { domain_id: domainId },
    });
  }

  /**
   * Rebuilds the per-domain sender aggregates from the raw records.
   *
   * Concurrency: the worker runs imports with concurrency 2, so two jobs for
   * the same domain can aggregate at once. Totals are recomputed from the
   * records (not incremented), so the only hazard is a stale read overwriting a
   * fresher write and delete/upsert interleaving. We therefore run the
   * read + delete + upserts in ONE transaction guarded by a transaction-scoped
   * advisory lock keyed on the domain: concurrent aggregations for the same
   * domain serialise (the second re-reads after the first commits), different
   * domains do not block each other, and the lock is released automatically on
   * commit/rollback. No schema change or new constraint is required.
   */
  async rebuildAggregates(domainId: string): Promise<void> {
    await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'dmarc_senders:' + domainId}))`;
        const records = await tx.dmarc_report_records.findMany({
          where: { domain_id: domainId },
          select: SENDER_RECORD_SELECT,
        });
        const grouped = groupSenderRecords(records);
        // Senders with no remaining supporting records (e.g. after the 120-day
        // retention purge) are removed together with their decisions.
        await tx.dmarc_senders.deleteMany({
          where: {
            domain_id: domainId,
            provider_key: { notIn: [...grouped.keys()] },
          },
        });
        // Sequential: statements on one transaction connection cannot overlap.
        for (const [key, value] of grouped.entries()) {
          await tx.dmarc_senders.upsert({
            where: {
              domain_id_provider_key: {
                domain_id: domainId,
                provider_key: key,
              },
            },
            create: {
              domain_id: domainId,
              provider_key: key,
              provider_name: value.name,
              source_ips: [...value.ips],
              classification: classificationFor(value.confidence),
              total_messages: value.total,
              passing_messages: value.passing,
              failing_messages: value.failing,
              spf_pass_count: value.spf,
              dkim_pass_count: value.dkim,
              dmarc_pass_count: value.dmarc,
              evidence: { sources: [...value.evidence] },
            },
            update: {
              provider_name: value.name,
              source_ips: [...value.ips],
              classification: classificationFor(value.confidence),
              total_messages: value.total,
              passing_messages: value.passing,
              failing_messages: value.failing,
              spf_pass_count: value.spf,
              dkim_pass_count: value.dkim,
              dmarc_pass_count: value.dmarc,
              evidence: { sources: [...value.evidence] },
              last_seen_at: value.lastSeen ?? new Date(),
            },
          });
        }
      },
      { timeout: 60_000 },
    );
  }
}
