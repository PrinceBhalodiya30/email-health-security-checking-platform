import { BadRequestException, Injectable } from '@nestjs/common';
import {
  accumulateAnalyticsRow,
  AnalyticsDayBucket,
  AnalyticsSourceBucket,
  clampDays,
  createAnalyticsDayBucket,
} from '../domain/analytics-aggregation';
import { classificationFor } from '../domain/sender-grouping';
import { DmarcAnalyticsRepository } from '../infrastructure/dmarc-analytics.repository';
import { DmarcSenderRepository } from '../infrastructure/dmarc-sender.repository';
import { DmarcAccessService } from './dmarc-access.service';

/** Read-only report analytics for the dashboard. Any workspace member (incl. VIEWER) may call these. */
@Injectable()
export class DmarcAnalyticsService {
  constructor(
    private readonly analytics: DmarcAnalyticsRepository,
    private readonly senders: DmarcSenderRepository,
    private readonly access: DmarcAccessService,
  ) {}

  /**
   * Domain-level aggregate statistics over reports that ended in the last
   * `days` days (default 30, max 120 = retention). Counts are in messages, not
   * report rows.
   */
  async getStats(domainId: string, userId: string, days?: number) {
    await this.access.assertDomain(domainId, userId);
    const windowDays = clampDays(days);
    const since = new Date(Date.now() - windowDays * 86_400_000);
    const rows = await this.analytics.queryTotals(domainId, since);
    const row = rows[0];
    const total = Number(row?.total ?? 0);
    const passing = Number(row?.passing ?? 0);
    return {
      windowDays,
      since: since.toISOString(),
      reports: Number(row?.reports ?? 0),
      totalMessages: total,
      dmarcPassMessages: passing,
      dmarcFailMessages: total - passing,
      // null (not 0) when there is no data: "no data" is not "0% passing".
      dmarcPassRate:
        total > 0 ? Math.round((passing / total) * 1000) / 10 : null,
      spfPassMessages: Number(row?.spf_pass ?? 0),
      dkimPassMessages: Number(row?.dkim_pass ?? 0),
      quarantinedMessages: Number(row?.quarantined ?? 0),
      rejectedMessages: Number(row?.rejected ?? 0),
    };
  }

  /**
   * Daily DMARC volume/pass series (UTC days, attributed to the report's begin
   * date) for charts. Days without reports are omitted, not zero-filled.
   */
  async getTimeSeries(domainId: string, userId: string, days?: number) {
    await this.access.assertDomain(domainId, userId);
    const windowDays = clampDays(days);
    const since = new Date(Date.now() - windowDays * 86_400_000);
    const rows = await this.analytics.queryDailySeries(domainId, since);
    return {
      windowDays,
      points: rows.map((row) => {
        const total = Number(row.total ?? 0);
        const passing = Number(row.passing ?? 0);
        return {
          date: new Date(row.day).toISOString().slice(0, 10),
          totalMessages: total,
          dmarcPassMessages: passing,
          dmarcFailMessages: total - passing,
          dmarcPassRate:
            total > 0 ? Math.round((passing / total) * 1000) / 10 : null,
        };
      }),
    };
  }

  /**
   * Chart + table data for the analytics tab (feature 3.6). Windows are
   * restricted to 7, 30 or 90 days. Every UTC day in the window is returned
   * (zero-filled) so the chart axis is continuous; each day carries the failing
   * sources behind it for hover/click details.
   */
  async getAnalytics(domainId: string, userId: string, days?: number) {
    await this.access.assertDomain(domainId, userId);
    const windowDays = days ?? 30;
    if (![7, 30, 90].includes(windowDays)) {
      throw new BadRequestException('days must be 7, 30 or 90.');
    }
    const now = new Date();
    const todayUtc = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
    );
    const startUtc = todayUtc - (windowDays - 1) * 86_400_000;
    const since = new Date(startUtc);

    const rows = await this.analytics.querySourceBreakdown(domainId, since);
    const decisions = await this.senders.listKeysWithStatus(domainId);
    const statusByKey = new Map<string, string>();
    for (const item of decisions) {
      if (item.provider_key) {
        statusByKey.set(
          item.provider_key,
          item.dmarc_sender_decisions?.status ?? 'UNREVIEWED',
        );
      }
    }

    const sources = new Map<string, AnalyticsSourceBucket>();
    const dayMap = new Map<string, AnalyticsDayBucket>();
    for (let t = startUtc; t <= todayUtc; t += 86_400_000) {
      dayMap.set(
        new Date(t).toISOString().slice(0, 10),
        createAnalyticsDayBucket(),
      );
    }

    for (const row of rows) {
      accumulateAnalyticsRow(row, statusByKey, sources, dayMap);
    }

    const toSource = (bucket: AnalyticsSourceBucket) => ({
      name: bucket.name,
      classification: classificationFor(bucket.confidence),
      status: bucket.status,
      sourceIps: [...bucket.ips],
      reverseDns: [...bucket.hostnames],
      messages: bucket.messages,
      failingMessages: bucket.failing,
      receiverDecisions: bucket.dispositions,
    });
    const all = [...sources.values()];
    let total = 0;
    let pass = 0;
    const points = [...dayMap.entries()].map(([date, d]) => {
      total += d.total;
      pass += d.pass;
      return {
        date,
        totalMessages: d.total,
        dmarcPassMessages: d.pass,
        dmarcFailMessages: d.fail,
        unknownSenderMessages: d.unknown,
        blockedSenderMessages: d.blocked,
        dmarcPassRate:
          d.total > 0 ? Math.round((d.pass / d.total) * 1000) / 10 : null,
        topFailingSources: [...d.failing.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([name, messages]) => ({ name, messages })),
      };
    });
    return {
      windowDays,
      since: since.toISOString(),
      totals: {
        totalMessages: total,
        dmarcPassMessages: pass,
        dmarcFailMessages: total - pass,
        dmarcPassRate:
          total > 0 ? Math.round((pass / total) * 1000) / 10 : null,
      },
      points,
      failingSources: all
        .filter((b) => b.failing > 0)
        .sort((a, b) => b.failing - a.failing)
        .slice(0, 10)
        .map(toSource),
      unknownSenders: all
        .filter((b) => b.confidence === 'UNKNOWN' && b.status !== 'APPROVED')
        .sort((a, b) => b.messages - a.messages)
        .slice(0, 10)
        .map(toSource),
    };
  }
}
