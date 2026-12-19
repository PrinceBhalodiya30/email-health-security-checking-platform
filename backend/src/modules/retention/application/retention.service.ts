import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { AuditAction } from '../../../common/audit/audit-actions';
import {
  OPERATIONAL_AUDIT_ACTIONS,
  PROTECTED_AUDIT_ACTIONS,
} from '../../../common/audit/audit-retention-tiers';
import { withAuditContext } from '../../../common/audit/with-audit-context';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

/**
 * Audit rows that are never auto-purged (share-link revocations are read back
 * by ShareLinkService; billing rows are the financial trail). Defined with the
 * per-action tier map in audit-retention-tiers.ts.
 */
export { PROTECTED_AUDIT_ACTIONS };

/** Upper bound of batches per table per run so one job can never run away. */
export const MAX_BATCHES_PER_TABLE = 200;

export interface RetentionSettings {
  sessionsDays: number;
  magicLinkDays: number;
  invitationsDays: number;
  testEmailRawDays: number;
  notificationLogsDays: number;
  monitoringHistoryDays: number;
  /** Legacy single value: fallback for both tiers; 0 disables. */
  auditLogsDays: number;
  /** OPERATIONAL-tier audit rows; 0 falls back to auditLogsDays. */
  auditOperationalDays: number;
  /** SECURITY-tier (and unknown-action) rows; 0 falls back to auditLogsDays. */
  auditSecurityDays: number;
  batchSize: number;
}

export type RetentionCounts = Record<string, number>;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Daily data-retention enforcement (worker job `retention.purge`).
 *
 * Design decisions:
 * - Windows come from env (RETENTION_*), not the `retention_policies` table:
 *   that table has no verified seed data, defaults to disabled, and has no
 *   reader today; env values are validated at boot and auditable in deploys.
 * - Every table is purged in LIMIT-sized batches (select ids, delete by id) so
 *   no statement locks a large table; each batch is independent, which makes
 *   the whole job idempotent and safe to retry or run concurrently.
 * - Only counts are logged (never row contents).
 * - Soft-deleted/anonymised users are NOT hard-deleted: audit_logs, scans,
 *   orders and other rows reference them with restrictive foreign keys and
 *   the row holds no personal data after anonymisation.
 */
@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  getSettings(batchSizeOverride?: number): RetentionSettings {
    const num = (key: string, fallback: number): number => {
      const value = Number(this.config.get<number | string>(key, fallback));
      return Number.isFinite(value) && value >= 0 ? value : fallback;
    };
    // The job payload batch size is a ceiling; the env value may lower it.
    const envBatch = num('RETENTION_PURGE_BATCH_SIZE', 500);
    const batch =
      batchSizeOverride === undefined
        ? envBatch
        : Math.min(batchSizeOverride, envBatch);
    return {
      sessionsDays: Math.max(1, num('RETENTION_SESSIONS_DAYS', 30)),
      magicLinkDays: Math.max(1, num('RETENTION_MAGIC_LINK_DAYS', 1)),
      invitationsDays: Math.max(1, num('RETENTION_INVITATIONS_DAYS', 30)),
      testEmailRawDays: Math.max(1, num('RETENTION_TEST_EMAIL_RAW_DAYS', 30)),
      notificationLogsDays: Math.max(
        1,
        num('RETENTION_NOTIFICATION_LOGS_DAYS', 180),
      ),
      monitoringHistoryDays: Math.max(
        1,
        num('RETENTION_MONITORING_HISTORY_DAYS', 400),
      ),
      auditLogsDays: num('RETENTION_AUDIT_LOGS_DAYS', 0),
      auditOperationalDays: num('RETENTION_AUDIT_OPERATIONAL_DAYS', 0),
      auditSecurityDays: num('RETENTION_AUDIT_SECURITY_DAYS', 0),
      batchSize: Math.max(1, Math.min(Math.floor(batch), 5000)),
    };
  }

  async purge(
    now: Date = new Date(),
    batchSizeOverride?: number,
  ): Promise<RetentionCounts> {
    const s = this.getSettings(batchSizeOverride);
    const cutoff = (days: number) => new Date(now.getTime() - days * DAY_MS);
    const counts: RetentionCounts = {};
    const batch = s.batchSize;

    const sessionsCutoff = cutoff(s.sessionsDays);
    counts.sessions = await this.deleteInBatches(
      batch,
      (take) =>
        this.prisma.sessions.findMany({
          where: {
            OR: [
              { expires_at: { lt: sessionsCutoff } },
              { revoked_at: { lt: sessionsCutoff } },
            ],
          },
          select: { id: true },
          take,
        }),
      (ids) => this.prisma.sessions.deleteMany({ where: { id: { in: ids } } }),
    );

    const magicCutoff = cutoff(s.magicLinkDays);
    counts.magic_link_tokens = await this.deleteInBatches(
      batch,
      (take) =>
        this.prisma.magic_link_tokens.findMany({
          where: {
            OR: [
              { used_at: { lt: magicCutoff } },
              { expires_at: { lt: magicCutoff } },
            ],
          },
          select: { id: true },
          take,
        }),
      (ids) =>
        this.prisma.magic_link_tokens.deleteMany({
          where: { id: { in: ids } },
        }),
    );

    counts.blocklist_cache = await this.deleteInBatches(
      batch,
      (take) =>
        this.prisma.blocklist_cache.findMany({
          where: { expires_at: { lt: now } },
          select: { id: true },
          take,
        }),
      (ids) =>
        this.prisma.blocklist_cache.deleteMany({ where: { id: { in: ids } } }),
    );
    counts.rdap_cache = await this.deleteInBatches(
      batch,
      (take) =>
        this.prisma.rdap_cache.findMany({
          where: { expires_at: { lt: now } },
          select: { id: true },
          take,
        }),
      (ids) =>
        this.prisma.rdap_cache.deleteMany({ where: { id: { in: ids } } }),
    );

    // Only finished invitations. PENDING ones are never deleted, even when
    // past expiry, until they are also older than the window.
    const inviteCutoff = cutoff(s.invitationsDays);
    counts.workspace_invitations = await this.deleteInBatches(
      batch,
      (take) =>
        this.prisma.workspace_invitations.findMany({
          where: {
            OR: [
              {
                status: { in: ['ACCEPTED', 'REVOKED', 'EXPIRED'] },
                updated_at: { lt: inviteCutoff },
              },
              { expires_at: { lt: inviteCutoff } },
            ],
          },
          select: { id: true },
          take,
        }),
      (ids) =>
        this.prisma.workspace_invitations.deleteMany({
          where: { id: { in: ids } },
        }),
    );

    // Raw message content is blanked, the parsed authentication results stay.
    const rawCutoff = cutoff(s.testEmailRawDays);
    counts.email_headers_raw = await this.deleteInBatches(
      batch,
      (take) =>
        this.prisma.email_headers.findMany({
          where: {
            raw: { not: null },
            raw_purged_at: null,
            created_at: { lt: rawCutoff },
          },
          select: { id: true },
          take,
        }),
      (ids) =>
        this.prisma.email_headers.updateMany({
          where: { id: { in: ids } },
          data: { raw: null, raw_purged_at: now },
        }),
    );

    const notifCutoff = cutoff(s.notificationLogsDays);
    counts.notification_logs = await this.deleteInBatches(
      batch,
      (take) =>
        this.prisma.notification_logs.findMany({
          where: { created_at: { lt: notifCutoff } },
          select: { id: true },
          take,
        }),
      (ids) =>
        this.prisma.notification_logs.deleteMany({
          where: { id: { in: ids } },
        }),
    );

    const monCutoff = cutoff(s.monitoringHistoryDays);
    counts.monitoring_history = await this.deleteInBatches(
      batch,
      (take) =>
        this.prisma.monitoring_history.findMany({
          where: { created_at: { lt: monCutoff } },
          select: { id: true },
          take,
        }),
      (ids) =>
        this.prisma.monitoring_history.deleteMany({
          where: { id: { in: ids } },
        }),
    );
    counts.scan_recheck_results = await this.deleteInBatches(
      batch,
      (take) =>
        this.prisma.scan_recheck_results.findMany({
          where: { checked_at: { lt: monCutoff } },
          select: { id: true },
          take,
        }),
      (ids) =>
        this.prisma.scan_recheck_results.deleteMany({
          where: { id: { in: ids } },
        }),
    );

    const opDays = s.auditOperationalDays || s.auditLogsDays;
    const secDays = s.auditSecurityDays || s.auditLogsDays;
    const auditCounts: Record<string, number> = {};
    if (opDays > 0) {
      auditCounts.operational = await this.purgeAudit(batch, {
        created_at: { lt: cutoff(opDays) },
        action: { in: [...OPERATIONAL_AUDIT_ACTIONS] },
      });
    }
    if (secDays > 0) {
      // Everything that is neither protected nor operational, so actions the
      // registry does not know about default to the longer tier.
      auditCounts.security = await this.purgeAudit(batch, {
        created_at: { lt: cutoff(secDays) },
        action: {
          notIn: [...PROTECTED_AUDIT_ACTIONS, ...OPERATIONAL_AUDIT_ACTIONS],
        },
      });
    }
    if (opDays > 0 || secDays > 0) {
      counts.audit_logs =
        (auditCounts.operational ?? 0) + (auditCounts.security ?? 0);
      if (counts.audit_logs > 0) {
        await this.prisma.audit_logs.create({
          data: withAuditContext({
            action: AuditAction.AUDIT_PURGED,
            entity_type: 'audit_logs',
            after: {
              operationalDays: opDays,
              securityDays: secDays,
              deleted: auditCounts,
            },
          }),
        });
      }
    }

    this.logger.log(
      `retention.purge completed counts=${JSON.stringify(counts)}`,
    );
    return counts;
  }

  /**
   * audit_logs is append-only (trigger audit_logs_no_delete). The trigger
   * allows a delete only when app.allow_audit_purge='on'. Set it with
   * transaction-local scope (is_local=true == SET LOCAL) so it vanishes at
   * commit/rollback and never leaks to other statements on the connection.
   */
  private purgeAudit(
    batch: number,
    where: Prisma.audit_logsWhereInput,
  ): Promise<number> {
    return this.deleteInBatches(
      batch,
      (take) =>
        this.prisma.audit_logs.findMany({ where, select: { id: true }, take }),
      (ids) =>
        this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.allow_audit_purge', 'on', true)`;
          return tx.audit_logs.deleteMany({ where: { id: { in: ids } } });
        }),
    );
  }

  private async deleteInBatches(
    batchSize: number,
    findIds: (take: number) => Promise<{ id: string }[]>,
    apply: (ids: string[]) => Promise<{ count: number }>,
  ): Promise<number> {
    let total = 0;
    for (let i = 0; i < MAX_BATCHES_PER_TABLE; i += 1) {
      const rows = await findIds(batchSize);
      if (rows.length === 0) break;
      const result = await apply(rows.map((row) => row.id));
      total += result.count;
      if (rows.length < batchSize) break;
    }
    return total;
  }
}
