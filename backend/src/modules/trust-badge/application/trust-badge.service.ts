import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import {
  BADGE_AGING_MAX_DAYS,
  BADGE_CURRENT_MAX_DAYS,
  BadgeGrade,
  PublicBadgeView,
  buildEmbedHtml,
  buildPublicBadgeView,
  generateBadgeId,
  isValidBadgeId,
} from '../domain/trust-badge.logic';
import { withAuditContext } from '../../../common/audit/with-audit-context';

export interface OwnerBadgeState {
  domainId: string;
  domain: string;
  /** Only verified domains may publish a badge (prevents badges for domains you do not control). */
  eligible: boolean;
  ineligibleReason: string | null;
  enabled: boolean;
  publicId: string | null;
  imageUrl: string | null;
  landingUrl: string | null;
  embedHtml: string | null;
  /** What the public would see right now, or null when no COMPLETE scan exists yet. */
  preview: {
    freshness: PublicBadgeView['freshness'];
    grade: BadgeGrade | null;
    score: number | null;
    scannedAt: string;
  } | null;
  policy: { currentMaxDays: number; agingMaxDays: number };
}

const DOMAIN_SELECT = {
  id: true,
  name: true,
  user_id: true,
  workspace_id: true,
  verification_status: true,
  badge_enabled: true,
  badge_public_id: true,
} satisfies Prisma.domainsSelect;
type DomainRow = Prisma.domainsGetPayload<{ select: typeof DOMAIN_SELECT }>;

@Injectable()
export class TrustBadgeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly workspaceAccess: WorkspaceAccessService,
  ) {}

  // ---------------------------------------------------------- owner side

  async listForUser(userId: string): Promise<OwnerBadgeState[]> {
    const workspaceId = await this.workspaceAccess.getActiveWorkspaceId(userId);
    if (!workspaceId) return [];
    const membership = await this.workspaceAccess.assertMembership(
      userId,
      workspaceId,
    );
    this.workspaceAccess.assertCanView(membership);
    const domains = await this.prisma.domains.findMany({
      where: { workspace_id: workspaceId, deleted_at: null },
      select: DOMAIN_SELECT,
      orderBy: { name: 'asc' },
      take: 100,
    });
    return Promise.all(domains.map((d) => this.toOwnerState(d)));
  }

  async getForOwner(
    userId: string,
    domainId: string,
  ): Promise<OwnerBadgeState> {
    const domain = await this.loadOwnedDomain(userId, domainId, 'view');
    return this.toOwnerState(domain);
  }

  async setEnabled(
    userId: string,
    domainId: string,
    enabled: boolean,
  ): Promise<OwnerBadgeState> {
    const domain = await this.loadOwnedDomain(userId, domainId, 'operate');
    if (enabled && domain.verification_status !== 'VERIFIED') {
      throw new ConflictException(
        'Verify ownership of this domain before enabling a public badge.',
      );
    }

    let publicId = domain.badge_public_id;
    if (enabled && !publicId) {
      publicId = await this.assignPublicId(domain.id);
    }
    if (domain.badge_enabled !== enabled) {
      await this.prisma.domains.update({
        where: { id: domain.id },
        data: { badge_enabled: enabled },
      });
      await this.prisma.audit_logs.create({
        data: withAuditContext({
          actor_user_id: userId,
          action: enabled
            ? 'domain.trust_badge_enabled'
            : 'domain.trust_badge_disabled',
          entity_type: 'domain',
          entity_id: domain.id,
          after: { enabled },
        }),
      });
    }
    return this.toOwnerState({
      ...domain,
      badge_enabled: enabled,
      badge_public_id: publicId,
    });
  }

  // ----------------------------------------------------------- public side

  /**
   * Resolve a public badge. Returns null for EVERY non-displayable case (invalid
   * format, unknown id, disabled, deleted, unverified, never scanned) so callers
   * cannot tell them apart. Reads the latest COMPLETE scan at request time, so a
   * new successful scan updates the badge without any extra write path.
   */
  async getPublicBadge(
    badgeId: string,
    now: Date = new Date(),
  ): Promise<PublicBadgeView | null> {
    if (!isValidBadgeId(badgeId)) return null;
    const domain = await this.prisma.domains.findFirst({
      where: {
        badge_public_id: badgeId,
        badge_enabled: true,
        deleted_at: null,
        workspaces: { deleted_at: null },
        verification_status: 'VERIFIED',
      },
      select: { id: true, name: true },
    });
    if (!domain) return null;
    const scan = await this.latestCompleteScan(domain.id);
    if (!scan) return null;
    return buildPublicBadgeView(domain.name, scan, now);
  }

  // ------------------------------------------------------------- internals

  private async latestCompleteScan(domainId: string) {
    const scan = await this.prisma.scans.findFirst({
      where: {
        domain_id: domainId,
        status: 'COMPLETE',
        grade: { not: null },
        score_total: { not: null },
        completed_at: { not: null },
      },
      orderBy: { completed_at: 'desc' },
      select: { grade: true, score_total: true, completed_at: true },
    });
    if (!scan?.grade || scan.score_total === null || !scan.completed_at) {
      return null;
    }
    return {
      grade: scan.grade,
      score: scan.score_total,
      scannedAt: scan.completed_at,
    };
  }

  private async assignPublicId(domainId: string): Promise<string> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const candidate = generateBadgeId();
      try {
        // Guarded write: never overwrite an id another request just assigned.
        const result = await this.prisma.domains.updateMany({
          where: { id: domainId, badge_public_id: null },
          data: { badge_public_id: candidate },
        });
        if (result.count === 1) return candidate;
        const current = await this.prisma.domains.findUnique({
          where: { id: domainId },
          select: { badge_public_id: true },
        });
        if (current?.badge_public_id) return current.badge_public_id;
      } catch (error) {
        if (!(
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        )) {
          throw error;
        }
      }
    }
    throw new ConflictException('Could not allocate a badge id. Try again.');
  }

  private async loadOwnedDomain(
    userId: string,
    domainId: string,
    level: 'view' | 'operate',
  ): Promise<DomainRow> {
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, deleted_at: null },
      select: DOMAIN_SELECT,
    });
    // 404 (not 403) for everything the caller may not see: no existence leak.
    if (!domain) throw new NotFoundException('Domain not found.');
    if (domain.workspace_id) {
      const membership = await this.workspaceAccess.getMembership(
        userId,
        domain.workspace_id,
      );
      if (!membership) throw new NotFoundException('Domain not found.');
      if (level === 'operate') {
        this.workspaceAccess.assertCanOperate(membership);
      } else {
        this.workspaceAccess.assertCanView(membership);
      }
    } else if (domain.user_id !== userId) {
      throw new NotFoundException('Domain not found.');
    }
    return domain;
  }

  private async toOwnerState(domain: DomainRow): Promise<OwnerBadgeState> {
    const eligible = domain.verification_status === 'VERIFIED';
    const scan = await this.latestCompleteScan(domain.id);
    const view = scan ? buildPublicBadgeView(domain.name, scan) : null;
    const publicId = domain.badge_public_id;
    const imageUrl = publicId
      ? `${this.apiBase()}/api/public/badges/${publicId}/badge.svg`
      : null;
    const landingUrl = publicId ? `${this.appBase()}/trust/${publicId}` : null;
    return {
      domainId: domain.id,
      domain: domain.name,
      eligible,
      ineligibleReason: eligible
        ? null
        : 'Verify ownership of this domain to publish a badge.',
      enabled: domain.badge_enabled,
      publicId,
      imageUrl,
      landingUrl,
      embedHtml:
        imageUrl && landingUrl
          ? buildEmbedHtml({ imageUrl, landingUrl, domain: domain.name })
          : null,
      preview: view
        ? {
            freshness: view.freshness,
            grade: view.grade,
            score: view.score,
            scannedAt: view.scannedAt.toISOString(),
          }
        : null,
      policy: {
        currentMaxDays: BADGE_CURRENT_MAX_DAYS,
        agingMaxDays: BADGE_AGING_MAX_DAYS,
      },
    };
  }

  private apiBase(): string {
    return this.config
      .get<string>('API_PUBLIC_URL', 'http://localhost:3000')
      .replace(/\/$/, '');
  }

  private appBase(): string {
    return this.config
      .get<string>('APP_PUBLIC_URL', 'http://localhost:3001')
      .replace(/\/$/, '');
  }
}
