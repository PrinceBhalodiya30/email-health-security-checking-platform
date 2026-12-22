import { Injectable, Logger } from '@nestjs/common';
import {
  WorkspaceAlertInput,
  WorkspaceAlertsService,
} from '../../notifications/application/workspace-alerts.service';
import {
  DMARC_ALERT_MAX_REPORT_AGE_DAYS,
  DMARC_ALERT_MAX_SENDERS_PER_REPORT,
  DMARC_DELIVERY_FAILURE_MIN_MESSAGES,
  DMARC_SENDER_FAILING_MIN_MESSAGES,
  DMARC_SENDER_FAILING_MIN_RATIO,
  DMARC_SPOOFING_MIN_FAILING_MESSAGES,
} from '../domain/dmarc.constants';
import { readinessAlertCopy } from '../domain/dmarc-readiness-alert';
import { groupSenderRecords } from '../domain/sender-grouping';
import { DmarcDomainRepository } from '../infrastructure/dmarc-domain.repository';
import { DmarcReportRepository } from '../infrastructure/dmarc-report.repository';
import { DmarcSenderRepository } from '../infrastructure/dmarc-sender.repository';
import { DmarcAccessService } from './dmarc-access.service';

/**
 * Workspace alerts raised from DMARC data. Protect only. Every method logs and
 * swallows its own failures: an alert problem must never fail report processing.
 */
@Injectable()
export class DmarcAlertsService {
  private readonly logger = new Logger(DmarcAlertsService.name);

  constructor(
    private readonly domains: DmarcDomainRepository,
    private readonly reports: DmarcReportRepository,
    private readonly senders: DmarcSenderRepository,
    private readonly access: DmarcAccessService,
    // Optional so a failure to wire alerts can never block DMARC processing.
    private readonly workspaceAlerts?: WorkspaceAlertsService,
  ) {}

  /**
   * Dedupe is per snapshot, so a domain that drops back and becomes ready again
   * can alert again.
   */
  async raiseReadinessAlert(
    domainId: string,
    domainName: string | null,
    snapshotId: string,
    status: 'READY_FOR_QUARANTINE' | 'READY_FOR_REJECT',
    counts: { passing: number; failing: number; unknown: number },
  ): Promise<void> {
    if (!this.workspaceAlerts || !domainName) return;
    try {
      if (!(await this.access.isContinuousDmarcEntitled(domainId))) return;
      const domain = await this.domains.findWorkspaceId(domainId);
      if (!domain) return;
      const copy = readinessAlertCopy(domainName, status, counts);
      await this.workspaceAlerts.notifyAdmins({
        workspaceId: domain.workspace_id,
        domainId,
        type: 'DMARC_READY_TO_ENFORCE',
        severity: 'LOW',
        title: copy.title,
        body: copy.body,
        recommendedAction: copy.recommendedAction,
        payload: { status, snapshotId, ...counts },
        dedupeSeed: `${domainId}:${snapshotId}`,
      });
    } catch (error) {
      this.logger.warn(
        `Could not raise DMARC readiness alert domain=${domainId}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  /**
   * Sender-level DMARC alerts for ONE just-processed aggregate report. Protect only
   * (continuous DMARC entitlement, which already honours the 7-day grace period).
   * Never fails report processing. Dedupe seeds are deterministic
   * (type + domain + sender key + report window) so re-processing a report or
   * retrying an import can never raise the same alert twice.
   *
   * - SENDER_FAILING: a sender the owner already trusts (APPROVED, or it had DMARC-passing
   *   mail in earlier reports) now has mostly failing mail in this report.
   * - SPOOFING_ATTEMPT: a BLOCKED sender, or a sender never seen passing and not approved,
   *   sent at least DMARC_SPOOFING_MIN_FAILING_MESSAGES failing messages, mostly failing.
   * - DELIVERY_FAILURE: for a trusted sender, receivers report applying a QUARANTINE/REJECT
   *   disposition to >= DMARC_DELIVERY_FAILURE_MIN_MESSAGES of its messages. This is derived
   *   only from the report's policy_evaluated disposition. DMARC aggregate reports contain no
   *   bounce or delivery-confirmation data, so it states what receivers say they did with
   *   the mail, not that delivery was verified.
   */
  async raiseSenderAlerts(
    domainId: string,
    domainName: string,
    importId: string,
  ): Promise<void> {
    if (!this.workspaceAlerts) return;
    try {
      const report = await this.reports.findByImportId(importId);
      if (!report) return;
      const ageMs = Date.now() - report.end_date.getTime();
      if (ageMs > DMARC_ALERT_MAX_REPORT_AGE_DAYS * 86_400_000) return;
      if (!(await this.access.isContinuousDmarcEntitled(domainId))) return;
      const domain = await this.domains.findWorkspaceId(domainId);
      if (!domain) return;

      const records = await this.reports.findRecordsForReport(report.id);
      const grouped = groupSenderRecords(records);
      const failingKeys = [...grouped.entries()]
        .filter(([, g]) => g.failing > 0)
        .sort((a, b) => b[1].failing - a[1].failing)
        .slice(0, 25);
      if (failingKeys.length === 0) return;
      const senderRows = await this.senders.findByProviderKeys(
        domainId,
        failingKeys.map(([key]) => key),
      );
      const byKey = new Map(senderRows.map((r) => [r.provider_key, r]));
      const window = `${report.begin_date.toISOString()}/${report.end_date.toISOString()}`;
      let raised = 0;
      for (const [key, g] of failingKeys) {
        if (raised >= DMARC_ALERT_MAX_SENDERS_PER_REPORT) break;
        const row = byKey.get(key);
        const status = row?.dmarc_sender_decisions?.status;
        if (status === 'IGNORED') continue;
        const priorPassing = Math.max(
          0,
          (row?.passing_messages ?? 0) - g.passing,
        );
        const failRatio = g.total > 0 ? g.failing / g.total : 0;
        const known =
          status !== 'BLOCKED' && (status === 'APPROVED' || priorPassing > 0);
        const base = {
          workspaceId: domain.workspace_id,
          domainId,
          payload: {
            senderKey: key,
            senderName: g.name,
            reportWindow: window,
            totalMessages: g.total,
            failingMessages: g.failing,
            decision: status ?? 'UNREVIEWED',
          },
        };
        const alerts: WorkspaceAlertInput[] = [];
        if (!known) {
          if (
            g.failing >= DMARC_SPOOFING_MIN_FAILING_MESSAGES &&
            (status === 'BLOCKED' ||
              failRatio >= DMARC_SENDER_FAILING_MIN_RATIO)
          ) {
            alerts.push({
              ...base,
              type: 'SPOOFING_ATTEMPT',
              severity: 'HIGH',
              title: `Possible spoofing of ${domainName}`,
              body: `${g.failing} message(s) from ${g.name} claiming to be ${domainName} failed DMARC in the report window ${window}. This source is ${status === 'BLOCKED' ? 'one you blocked' : 'not an approved sender'}.`,
              recommendedAction:
                'Review this source in the DMARC sender list. If it is not yours, move towards a quarantine or reject policy.',
              dedupeSeed: `SPOOFING_ATTEMPT:${domainId}:${key}:${window}`,
            });
          }
        } else {
          if (
            g.failing >= DMARC_SENDER_FAILING_MIN_MESSAGES &&
            failRatio >= DMARC_SENDER_FAILING_MIN_RATIO
          ) {
            alerts.push({
              ...base,
              type: 'SENDER_FAILING',
              severity: 'MEDIUM',
              title: `${g.name} is failing DMARC for ${domainName}`,
              body: `${g.failing} of ${g.total} message(s) from ${g.name}, a sender that previously passed, failed DMARC in the report window ${window}.`,
              recommendedAction:
                'Check that SPF and DKIM for this sender are still set up and aligned with your domain.',
              dedupeSeed: `SENDER_FAILING:${domainId}:${key}:${window}`,
            });
          }
          const enforced = g.dispositions.QUARANTINE + g.dispositions.REJECT;
          if (enforced >= DMARC_DELIVERY_FAILURE_MIN_MESSAGES) {
            alerts.push({
              ...base,
              type: 'DELIVERY_FAILURE',
              severity: 'HIGH',
              title: `Mail from ${g.name} is being quarantined or rejected`,
              body: `Receivers report applying a quarantine or reject action to ${enforced} message(s) from ${g.name} for ${domainName} in the report window ${window}. This is what receivers say they did according to the DMARC report; it is not a bounce confirmation.`,
              recommendedAction:
                'Fix authentication for this sender so legitimate mail is not filtered.',
              payload: { ...base.payload, enforcedMessages: enforced },
              dedupeSeed: `DELIVERY_FAILURE:${domainId}:${key}:${window}`,
            });
          }
        }
        for (const alert of alerts) {
          await this.workspaceAlerts.notifyAdmins(alert);
        }
        if (alerts.length > 0) raised += 1;
      }
    } catch (error) {
      this.logger.warn(
        `Could not raise DMARC sender alerts domain=${domainId}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }
}
