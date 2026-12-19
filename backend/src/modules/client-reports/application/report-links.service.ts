import { createHash, randomBytes } from 'node:crypto';
import {
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { WorkspaceBrandingService } from '../../workspaces/application/workspace-branding.service';
import { Branding } from '../../workspaces/application/branding';
import { withAuditContext } from '../../../common/audit/with-audit-context';

export const REPORT_LINK_DEFAULT_DAYS = 90;
export const REPORT_LINK_MAX_DAYS = 365;
const HISTORY_LIMIT = 30;
const UNAVAILABLE = 'This report is no longer available.';

export type PublicCheckStatus =
  'PASS' | 'WARN' | 'FAIL' | 'INFO' | 'NOT_ASSESSED';

export interface PublicBrandedReport {
  branding: Branding;
  domain: string;
  generatedAt: string;
  latest: {
    scannedAt: string | null;
    score: number | null;
    grade: string | null;
    checks: Array<{
      type: string;
      status: PublicCheckStatus;
      summary: string | null;
    }>;
  } | null;
  history: Array<{
    scannedAt: string | null;
    score: number | null;
    grade: string | null;
  }>;
}

export function hashReportToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function publicStatus(status: string): PublicCheckStatus {
  if (
    status === 'PASS' ||
    status === 'WARN' ||
    status === 'FAIL' ||
    status === 'INFO'
  ) {
    return status;
  }
  // SKIPPED / ERROR: the check was not performed, never present as a pass.
  return 'NOT_ASSESSED';
}

@Injectable()
export class ReportLinksService {
  private readonly logger = new Logger(ReportLinksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: WorkspaceAccessService,
    private readonly branding: WorkspaceBrandingService,
  ) {}

  private async authorise(
    userId: string,
    domainId: string,
    level: 'view' | 'operate',
  ): Promise<{ workspaceId: string }> {
    const workspaceId = await this.access.getWorkspaceIdForDomain(
      userId,
      domainId,
    );
    if (!workspaceId) throw new NotFoundException('Domain not found.');
    const membership = await this.access.assertMembership(userId, workspaceId);
    if (level === 'operate') this.access.assertCanOperate(membership);
    else this.access.assertCanView(membership);
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, workspace_id: workspaceId, deleted_at: null },
      select: { id: true },
    });
    if (!domain) throw new NotFoundException('Domain not found.');
    return { workspaceId };
  }

  async create(
    userId: string,
    domainId: string,
    expiresInDays: number = REPORT_LINK_DEFAULT_DAYS,
    now: Date = new Date(),
  ) {
    const { workspaceId } = await this.authorise(userId, domainId, 'operate');
    const days = Math.min(
      REPORT_LINK_MAX_DAYS,
      Math.max(1, Math.floor(expiresInDays)),
    );
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(now.getTime() + days * 86_400_000);
    const row = await this.prisma.report_share_links.create({
      data: {
        workspace_id: workspaceId,
        domain_id: domainId,
        token_hash: hashReportToken(token),
        created_by_user_id: userId,
        expires_at: expiresAt,
      },
    });
    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: userId,
        action: 'report_link.created',
        entity_type: 'report_share_link',
        entity_id: row.id,
        after: { domainId, workspaceId, expiresAt: expiresAt.toISOString() },
      }),
    });
    // The raw token is returned exactly once and is never stored or logged.
    return { id: row.id, token, path: `/r/${token}`, expiresAt };
  }

  async list(userId: string, domainId: string) {
    const { workspaceId } = await this.authorise(userId, domainId, 'view');
    const rows = await this.prisma.report_share_links.findMany({
      where: { domain_id: domainId, workspace_id: workspaceId },
      orderBy: { created_at: 'desc' },
      take: 50,
    });
    const now = Date.now();
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      revokedAt: r.revoked_at,
      lastViewedAt: r.last_viewed_at,
      status: r.revoked_at
        ? 'REVOKED'
        : r.expires_at && r.expires_at.getTime() <= now
          ? 'EXPIRED'
          : 'ACTIVE',
    }));
  }

  async revoke(userId: string, domainId: string, linkId: string) {
    const { workspaceId } = await this.authorise(userId, domainId, 'operate');
    const link = await this.prisma.report_share_links.findFirst({
      where: { id: linkId, domain_id: domainId, workspace_id: workspaceId },
    });
    if (!link) throw new NotFoundException('Report link not found.');
    if (!link.revoked_at) {
      await this.prisma.report_share_links.update({
        where: { id: link.id },
        data: { revoked_at: new Date() },
      });
      await this.prisma.audit_logs.create({
        data: withAuditContext({
          actor_user_id: userId,
          action: 'report_link.revoked',
          entity_type: 'report_share_link',
          entity_id: link.id,
          after: { domainId, workspaceId },
        }),
      });
    }
    return { id: link.id, status: 'REVOKED' as const };
  }

  /** Public, unauthenticated, read-only view. */
  async getPublic(
    token: string,
    now: Date = new Date(),
  ): Promise<PublicBrandedReport> {
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) {
      throw new NotFoundException(UNAVAILABLE);
    }
    const link = await this.prisma.report_share_links.findUnique({
      where: { token_hash: hashReportToken(token) },
      include: {
        domain: {
          select: {
            id: true,
            name: true,
            deleted_at: true,
            last_scan_id: true,
          },
        },
        workspace: { select: { deleted_at: true } },
      },
    });
    if (!link) throw new NotFoundException(UNAVAILABLE);
    if (
      link.revoked_at ||
      (link.expires_at && link.expires_at.getTime() <= now.getTime()) ||
      link.domain.deleted_at ||
      link.workspace.deleted_at
    ) {
      throw new GoneException(UNAVAILABLE);
    }

    const scans = await this.prisma.scans.findMany({
      where: {
        domain_id: link.domain.id,
        status: { in: ['COMPLETE', 'PARTIAL'] },
      },
      orderBy: { completed_at: 'desc' },
      take: HISTORY_LIMIT,
      select: { id: true, score_total: true, grade: true, completed_at: true },
    });
    const latestScan = scans[0] ?? null;
    const checks = latestScan
      ? await this.prisma.scan_checks.findMany({
          where: { scan_id: latestScan.id },
          orderBy: { check_type: 'asc' },
          select: { check_type: true, status: true, summary: true },
        })
      : [];

    this.prisma.report_share_links
      .update({ where: { id: link.id }, data: { last_viewed_at: now } })
      .catch((e: unknown) =>
        this.logger.warn(
          `last_viewed_at update failed: ${e instanceof Error ? e.message : 'unknown'}`,
        ),
      );

    return {
      branding: await this.branding.read(link.workspace_id),
      domain: link.domain.name,
      generatedAt: now.toISOString(),
      latest: latestScan
        ? {
            scannedAt: latestScan.completed_at?.toISOString() ?? null,
            score: latestScan.score_total,
            grade: latestScan.grade,
            checks: checks.map((c) => ({
              type: c.check_type,
              status: publicStatus(c.status),
              summary: c.summary,
            })),
          }
        : null,
      history: scans
        .map((s) => ({
          scannedAt: s.completed_at?.toISOString() ?? null,
          score: s.score_total,
          grade: s.grade,
        }))
        .reverse(),
    };
  }
}
