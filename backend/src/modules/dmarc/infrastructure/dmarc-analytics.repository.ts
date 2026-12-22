import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import type { AnalyticsRow, SqlCount } from '../domain/analytics-aggregation';

/** Raw aggregate queries behind the stats, time-series and analytics endpoints. */
@Injectable()
export class DmarcAnalyticsRepository {
  constructor(private readonly prisma: PrismaService) {}

  queryTotals(domainId: string, since: Date) {
    return this.prisma.$queryRaw<
      Array<{
        total: SqlCount;
        passing: SqlCount;
        spf_pass: SqlCount;
        dkim_pass: SqlCount;
        quarantined: SqlCount;
        rejected: SqlCount;
        reports: SqlCount;
      }>
    >(Prisma.sql`
      SELECT
        COALESCE(SUM(rec.message_count), 0) AS total,
        COALESCE(SUM(rec.message_count) FILTER (WHERE rec.dmarc_pass), 0) AS passing,
        COALESCE(SUM(rec.message_count) FILTER (WHERE rec.spf_result = 'PASS'), 0) AS spf_pass,
        COALESCE(SUM(rec.message_count) FILTER (WHERE rec.dkim_result = 'PASS'), 0) AS dkim_pass,
        COALESCE(SUM(rec.message_count) FILTER (WHERE rec.disposition = 'QUARANTINE'), 0) AS quarantined,
        COALESCE(SUM(rec.message_count) FILTER (WHERE rec.disposition = 'REJECT'), 0) AS rejected,
        COUNT(DISTINCT rep.id) AS reports
      FROM dmarc_report_records rec
      JOIN dmarc_reports rep ON rep.id = rec.report_id
      WHERE rec.domain_id = ${domainId} AND rep.end_date >= ${since}
    `);
  }

  queryDailySeries(domainId: string, since: Date) {
    return this.prisma.$queryRaw<
      Array<{ day: Date; total: SqlCount; passing: SqlCount }>
    >(Prisma.sql`
      SELECT
        date_trunc('day', rep.begin_date AT TIME ZONE 'UTC') AS day,
        COALESCE(SUM(rec.message_count), 0) AS total,
        COALESCE(SUM(rec.message_count) FILTER (WHERE rec.dmarc_pass), 0) AS passing
      FROM dmarc_report_records rec
      JOIN dmarc_reports rep ON rep.id = rec.report_id
      WHERE rec.domain_id = ${domainId} AND rep.end_date >= ${since}
      GROUP BY 1
      ORDER BY 1 ASC
    `);
  }

  querySourceBreakdown(domainId: string, since: Date) {
    return this.prisma.$queryRaw<AnalyticsRow[]>(Prisma.sql`
      SELECT
        date_trunc('day', rep.begin_date AT TIME ZONE 'UTC') AS day,
        host(rec.source_ip) AS source_ip,
        rec.provider_hint,
        rec.reverse_dns,
        rec.spf_result::text AS spf_result,
        rec.dkim_result::text AS dkim_result,
        rec.dmarc_pass,
        rec.disposition::text AS disposition,
        COALESCE(SUM(rec.message_count), 0) AS messages
      FROM dmarc_report_records rec
      JOIN dmarc_reports rep ON rep.id = rec.report_id
      WHERE rec.domain_id = ${domainId} AND rep.end_date >= ${since}
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
    `);
  }
}
