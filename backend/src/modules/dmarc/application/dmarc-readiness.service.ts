import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { isDnsNotFoundError } from '../../scanner/infrastructure/checkers/checker.constants';
import {
  DMARC_READINESS_MIN_COVERAGE_DAYS,
  DMARC_READINESS_RECENT_DAYS,
} from '../domain/dmarc.constants';
import { parseDmarcTags } from '../domain/dmarc-record-tags';
import {
  buildActionableSenders,
  buildNextSteps,
  computeCoverageWindow,
  resolveReadinessStatus,
  resolveRecommendedNextPolicy,
} from '../domain/dmarc-readiness';
import {
  shouldAlertReadiness,
  type ReadinessStatus,
} from '../domain/dmarc-readiness-alert';
import { groupSenderRecords } from '../domain/sender-grouping';
import { recommendSenderAction } from '../domain/sender-identification';
import { DmarcDomainRepository } from '../infrastructure/dmarc-domain.repository';
import { DmarcReadinessRepository } from '../infrastructure/dmarc-readiness.repository';
import { DmarcReportRepository } from '../infrastructure/dmarc-report.repository';
import { DmarcSenderRepository } from '../infrastructure/dmarc-sender.repository';
import { DmarcAccessService } from './dmarc-access.service';
import { DmarcAlertsService } from './dmarc-alerts.service';
import { DmarcSettings } from './dmarc-settings';

/** "Is this domain ready to move to quarantine/reject?" — computed from recent report traffic. */
@Injectable()
export class DmarcReadinessService {
  private readonly logger = new Logger(DmarcReadinessService.name);

  constructor(
    private readonly domains: DmarcDomainRepository,
    private readonly reports: DmarcReportRepository,
    private readonly senders: DmarcSenderRepository,
    private readonly readiness: DmarcReadinessRepository,
    private readonly access: DmarcAccessService,
    private readonly alerts: DmarcAlertsService,
    private readonly settings: DmarcSettings,
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
  ) {}

  async getReadiness(domainId: string, userId: string) {
    await this.access.assertDomain(domainId, userId);
    return this.recalculateReadiness(domainId, { persistSnapshot: false });
  }

  async recalculateReadiness(
    domainId: string,
    options: { persistSnapshot?: boolean } = {},
  ) {
    const reports = await this.reports.findCoverageWindows(domainId);
    const allSenders = await this.senders.listWithDecisions(domainId);
    const domain = await this.domains.findName(domainId);
    const currentPolicy = await this.fetchCurrentDmarcPolicy(
      domain?.name ?? null,
      domainId,
    );
    const { coverageStart, coverageEnd, coverageDays } =
      computeCoverageWindow(reports);

    // Readiness is judged on RECENT traffic only. All-time sender totals would
    // let one failure from months ago block enforcement until retention purges
    // it. Senders with no records in the window are "outdated": they are not
    // counted and cannot block.
    const recentCutoff = new Date(
      Date.now() - DMARC_READINESS_RECENT_DAYS * 86_400_000,
    );
    const recentRecords = await this.reports.findRecentRecords(
      domainId,
      recentCutoff,
    );
    const recentBySender = groupSenderRecords(recentRecords);
    const senders = allSenders.flatMap((sender) => {
      const recent = sender.provider_key
        ? recentBySender.get(sender.provider_key)
        : undefined;
      if (!recent) return [];
      return [
        {
          ...sender,
          total_messages: recent.total,
          passing_messages: recent.passing,
          failing_messages: recent.failing,
          dmarc_pass_count: recent.dmarc,
          recommendation: recommendSenderAction({
            name: sender.provider_name,
            confidence: recent.confidence,
            status: sender.dmarc_sender_decisions?.status ?? 'UNREVIEWED',
            totalMessages: recent.total,
            failingMessages: recent.failing,
            spfAlignedMessages: recent.spfAligned,
            dkimAlignedMessages: recent.dkimAligned,
          }),
        },
      ];
    });
    const outdatedSenders = allSenders.length - senders.length;

    const nonBlockedSenders = senders.filter(
      (s) => s.dmarc_sender_decisions?.status !== 'BLOCKED',
    );
    const blockedCount = senders.length - nonBlockedSenders.length;

    const passing = nonBlockedSenders.filter(
      (sender) =>
        sender.failing_messages === 0 &&
        sender.passing_messages > 0 &&
        sender.dmarc_pass_count > 0,
    ).length;
    const failingNonBlocked = nonBlockedSenders.filter(
      (sender) => sender.failing_messages > 0 || sender.dmarc_pass_count === 0,
    );
    const unknownNonBlocked = nonBlockedSenders.filter(
      (sender) =>
        sender.classification === 'UNKNOWN' ||
        sender.classification === 'UNVERIFIED',
    );
    // Informational only: an undecided sender that authenticates cleanly must
    // not hold up enforcement. Failing senders are already blockers above.
    const unresolvedDecisions = senders.filter(
      (sender) =>
        !sender.dmarc_sender_decisions ||
        sender.dmarc_sender_decisions.status === 'UNREVIEWED',
    );
    const ignoredUnauthenticated = nonBlockedSenders.filter(
      (sender) =>
        sender.dmarc_sender_decisions?.status === 'IGNORED' &&
        (sender.failing_messages > 0 ||
          sender.dmarc_pass_count === 0 ||
          sender.classification === 'UNKNOWN'),
    );

    const actionableSenders = buildActionableSenders(
      failingNonBlocked,
      ignoredUnauthenticated,
    );

    const minMessages = this.settings.minReadinessMessages();
    const status = resolveReadinessStatus({
      coverageDays,
      meaningfulMessageCount: senders.reduce(
        (sum, sender) => sum + (sender.total_messages ?? 0),
        0,
      ),
      minMessages,
      nonBlockedCount: nonBlockedSenders.length,
      hasBlockers: actionableSenders.length > 0,
      currentPolicy,
    });
    const recommendedNextPolicy = resolveRecommendedNextPolicy(
      status,
      currentPolicy,
    );

    const identifiedSenders = nonBlockedSenders.filter(
      (s) => s.classification === 'IDENTIFIED',
    ).length;

    const requirements = [
      {
        key: 'coverage',
        label: `At least ${DMARC_READINESS_MIN_COVERAGE_DAYS} days of report data`,
        met: coverageDays >= DMARC_READINESS_MIN_COVERAGE_DAYS,
        detail: `${coverageDays} day(s) of reports received.`,
      },
      {
        key: 'volume',
        label: `At least ${minMessages} messages reported in the last ${DMARC_READINESS_RECENT_DAYS} days`,
        met:
          senders.reduce(
            (sum, sender) => sum + (sender.total_messages ?? 0),
            0,
          ) >= minMessages,
        detail: null as string | null,
      },
      {
        key: 'senders',
        label: 'Every legitimate sender passes DMARC',
        met: actionableSenders.length === 0 && nonBlockedSenders.length > 0,
        detail:
          actionableSenders.length > 0
            ? `${actionableSenders.length} sender(s) need fixing first.`
            : null,
      },
    ];
    const nextSteps = buildNextSteps(
      status,
      currentPolicy,
      recommendedNextPolicy,
      actionableSenders.length,
    );

    const details = {
      requirements,
      nextSteps,
      coverageDays,
      fixSendersFirst: actionableSenders.length,
      blockedSenders: blockedCount,
      unresolvedDecisions: unresolvedDecisions.length,
      outdatedSenders,
      recentWindowDays: DMARC_READINESS_RECENT_DAYS,
      ignoredUnauthenticatedSenders: ignoredUnauthenticated.length,
      recommendedNextPolicy,
      actionableSenders,
    };

    if (options.persistSnapshot) {
      // A failed lookup must not block the snapshot: it only means no alert this time.
      let previous: { status: ReadinessStatus } | null | undefined;
      try {
        previous = await this.readiness.findLatestStatus(domainId);
      } catch {
        previous = undefined;
      }
      const snapshot = await this.readiness.createSnapshot({
        domainId,
        status,
        coverageStart,
        coverageEnd,
        identifiedSenders,
        passingSenders: passing,
        failingSenders: failingNonBlocked.length,
        unknownSenders: unknownNonBlocked.length,
        details,
      });
      if (
        previous !== undefined &&
        shouldAlertReadiness(previous?.status ?? null, status, currentPolicy)
      ) {
        await this.alerts.raiseReadinessAlert(
          domainId,
          domain?.name ?? null,
          snapshot.id,
          status as 'READY_FOR_QUARANTINE' | 'READY_FOR_REJECT',
          {
            passing,
            failing: failingNonBlocked.length,
            unknown: unknownNonBlocked.length,
          },
        );
      }
    }

    return {
      status,
      currentPolicy,
      coverageStart,
      coverageEnd,
      coverageDays,
      identifiedSenders,
      passingSenders: passing,
      failingSenders: failingNonBlocked.length,
      unknownSenders: unknownNonBlocked.length,
      fixSendersFirst: actionableSenders.length,
      blockedSenders: blockedCount,
      unresolvedDecisions: unresolvedDecisions.length,
      outdatedSenders,
      recentWindowDays: DMARC_READINESS_RECENT_DAYS,
      recommendedNextPolicy,
      requirements,
      nextSteps,
      actionableSenders,
    };
  }

  private async fetchCurrentDmarcPolicy(
    domainName: string | null,
    domainId: string,
  ): Promise<string> {
    if (!domainName) return 'none';
    try {
      const rows = await this.dnsResolver.resolveTxt(`_dmarc.${domainName}`);
      const record = rows
        .map((row) => row.join(''))
        .find((item) => /^v\s*=\s*dmarc1/i.test(item.trim()));
      return record
        ? (parseDmarcTags(record).p?.toLowerCase() ?? 'none')
        : 'none';
    } catch (error) {
      if (!isDnsNotFoundError(error)) {
        this.logger.warn(
          `Could not retrieve DMARC policy for readiness domainId=${domainId}`,
        );
        return 'unknown';
      }
      return 'none';
    }
  }
}
