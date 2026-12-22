import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { disableDeletedScopeDependents } from './domain-deletion-cleanup';
import { Prisma } from '@prisma/client';
import { DomainValidatorService } from '../../../common/domain/domain-validator.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { DomainVerificationService } from './domain-verification.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { withAuditContext } from '../../../common/audit/with-audit-context';

/** Fallback only. The approved limit is read from plans.max_domains via EntitlementsService. */
export const MAX_DOMAINS_PER_ACCOUNT = 25;

@Injectable()
export class DomainsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly domainValidator: DomainValidatorService,
    private readonly verificationService: DomainVerificationService,
    // Required for injection: a module that forgot WorkspacesModule must fail at
    // boot, not silently run without workspace/role checks.
    private readonly workspaceAccess?: WorkspaceAccessService,
    // Required for injection: the saved-domain limit must come from the approved plan data.
    private readonly entitlements?: EntitlementsService,
  ) {}

  async addDomain(input: {
    userId: string;
    rawDomain: string;
    dnsProvider?: string;
    mailProvider?: string;
  }) {
    const normalized = this.domainValidator.validateAndNormalize(
      input.rawDomain,
    );
    let workspaceId: string | null = null;
    if (this.workspaceAccess) {
      workspaceId = await this.workspaceAccess.getActiveWorkspaceId(
        input.userId,
      );
      if (!workspaceId) {
        workspaceId = await this.workspaceAccess.ensurePersonalWorkspace(
          input.userId,
        );
      }
      const membership = await this.workspaceAccess.assertMembership(
        input.userId,
        workspaceId,
      );
      this.workspaceAccess.assertCanOperate(membership);
    }

    // Within a workspace a domain may exist once, whichever member added it;
    // without a workspace the check falls back to the individual account.
    const existing = await this.prisma.domains.findFirst({
      where: {
        name: normalized,
        deleted_at: null,
        ...(workspaceId
          ? { workspace_id: workspaceId }
          : { user_id: input.userId }),
      },
    });
    if (existing) {
      throw new ConflictException(
        `Domain ${normalized} is already managed in your account.`,
      );
    }

    const claimedElsewhere = await this.prisma.domains.findFirst({
      where: {
        name: normalized,
        deleted_at: null,
        verified_at: { not: null },
        ...(workspaceId
          ? { workspace_id: { not: workspaceId } }
          : { user_id: { not: input.userId } }),
      },
      select: { id: true },
    });
    if (claimedElsewhere) {
      throw new ConflictException(
        `Domain ${normalized} cannot be added to this account. If you own it, contact support to resolve the ownership claim.`,
      );
    }

    if (!workspaceId) {
      // Every domain belongs to exactly one workspace (workspace_id is NOT NULL).
      throw new ConflictException('A workspace is required to save a domain.');
    }
    const createData = {
      user_id: input.userId,
      workspace_id: workspaceId,
      name: normalized,
      dns_provider: input.dnsProvider?.trim() || null,
      mail_provider: input.mailProvider?.trim() || null,
    };
    let created: Awaited<ReturnType<DomainsService['createWithinLimit']>>;
    try {
      created = await this.createWithinLimit(
        workspaceId,
        input.userId,
        createData,
      );
    } catch (error) {
      // Two members adding the same domain at once both pass the check above;
      // the partial unique indexes (workspace+name, user+name) decide the race.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `Domain ${normalized} is already managed in your account.`,
        );
      }
      throw error;
    }

    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: input.userId,
        action: 'domain.added',
        entity_type: 'domain',
        entity_id: created.id,
        after: { name: created.name },
      }),
    });

    return {
      ...this.mapDomain(created),
      enteredDomain: input.rawDomain,
    };
  }

  /**
   * Enforces the per-account domain limit atomically: a transaction-scoped
   * advisory lock serialises concurrent adds for the same workspace/user so
   * two simultaneous requests cannot both pass the count check at 24 domains.
   */
  private async createWithinLimit(
    workspaceId: string | null,
    userId: string,
    data: Prisma.domainsUncheckedCreateInput,
  ) {
    const limit =
      workspaceId && this.entitlements
        ? (await this.entitlements.getWorkspaceEntitlements(workspaceId))
            .maxSavedDomains
        : MAX_DOMAINS_PER_ACCOUNT;
    const limitError = () =>
      new ConflictException(
        `You can manage up to ${limit} domains per workspace.`,
      );
    // The database trigger is the race-proof backstop; map its rejection to the same 409.
    const isDbLimit = (error: unknown) =>
      error instanceof Error && /at most \d+ saved domains/.test(error.message);
    const countWhere = {
      deleted_at: null,
      ...(workspaceId ? { workspace_id: workspaceId } : { user_id: userId }),
    };
    try {
      const lockKey = `domain-limit:${workspaceId ?? userId}`;
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
        const count = await tx.domains.count({ where: countWhere });
        if (count >= limit) {
          throw limitError();
        }
        return tx.domains.create({ data });
      });
    } catch (error) {
      if (isDbLimit(error)) throw limitError();
      throw error;
    }
  }

  async listDomains(
    userId: string,
    pagination?: { page: number; limit: number },
  ) {
    const page = pagination?.page ?? 1;
    const limit = pagination?.limit ?? 20;
    let workspaceId: string | null = null;
    if (this.workspaceAccess) {
      workspaceId =
        (await this.workspaceAccess.getActiveWorkspaceId(userId)) ??
        (await this.workspaceAccess.ensurePersonalWorkspace(userId));
      await this.workspaceAccess.assertMembership(userId, workspaceId);
    }
    const where = {
      deleted_at: null,
      ...(workspaceId ? { workspace_id: workspaceId } : { user_id: userId }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.domains.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          scans_scans_domain_idTodomains: {
            orderBy: { created_at: 'desc' },
            take: 14,
            select: {
              id: true,
              score_total: true,
              grade: true,
              created_at: true,
              findings: {
                where: {
                  severity: { in: ['HIGH', 'CRITICAL'] },
                },
                orderBy: { severity: 'desc' },
                select: { id: true, title: true, severity: true },
              },
              scan_checks: {
                where: { check_type: 'DMARC' },
                take: 1,
                select: {
                  status: true,
                  details: true,
                },
              },
            },
          },
          alerts: {
            where: { lifecycle_status: 'OPEN' },
            select: { id: true },
          },
        },
      }),
      this.prisma.domains.count({ where }),
    ]);
    return {
      items: rows.map((r) =>
        this.mapDomain(r, r.scans_scans_domain_idTodomains, r.alerts),
      ),
      total,
      page,
      limit,
      maxDomains:
        workspaceId && this.entitlements
          ? (await this.entitlements.getWorkspaceEntitlements(workspaceId))
              .maxSavedDomains
          : MAX_DOMAINS_PER_ACCOUNT,
    };
  }

  async getDomain(domainId: string, userId: string) {
    let workspaceId: string | null = null;
    if (this.workspaceAccess) {
      workspaceId =
        (await this.workspaceAccess.getWorkspaceIdForDomain(
          userId,
          domainId,
        )) ?? (await this.workspaceAccess.ensurePersonalWorkspace(userId));
      await this.workspaceAccess.assertMembership(userId, workspaceId);
    }
    const row = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        deleted_at: null,
        ...(workspaceId ? { workspace_id: workspaceId } : {}),
      },
      include: {
        scans_scans_domain_idTodomains: {
          orderBy: { created_at: 'desc' },
          take: 10,
          select: {
            id: true,
            status: true,
            score_total: true,
            grade: true,
            created_at: true,
          },
        },
      },
    });

    if (!row) {
      throw new NotFoundException('Managed domain not found.');
    }

    const latestScored = row.scans_scans_domain_idTodomains.find(
      (s) => s.score_total !== null,
    );
    return {
      ...this.mapDomain(row),
      currentScore: latestScored?.score_total ?? row.current_score,
      currentGrade: latestScored?.grade ?? row.current_grade,
      recentScans: row.scans_scans_domain_idTodomains.map((s) => ({
        scanId: s.id,
        status: s.status,
        scoreTotal: s.score_total,
        grade: s.grade,
        createdAt: s.created_at.toISOString(),
      })),
    };
  }

  async updateDomainMetadata(
    domainId: string,
    userId: string,
    data: { dnsProvider?: string; mailProvider?: string },
  ) {
    let workspaceId: string | null = null;
    if (this.workspaceAccess) {
      workspaceId =
        (await this.workspaceAccess.getWorkspaceIdForDomain(
          userId,
          domainId,
        )) ?? (await this.workspaceAccess.ensurePersonalWorkspace(userId));
      const membership = await this.workspaceAccess.assertMembership(
        userId,
        workspaceId,
      );
      this.workspaceAccess.assertCanOperate(membership);
    }
    const existing = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        deleted_at: null,
        ...(workspaceId ? { workspace_id: workspaceId } : {}),
      },
    });
    if (!existing) {
      throw new NotFoundException('Managed domain not found.');
    }

    const updated = await this.prisma.domains.update({
      where: { id: existing.id },
      data: {
        ...(data.dnsProvider !== undefined
          ? { dns_provider: data.dnsProvider.trim() || null }
          : {}),
        ...(data.mailProvider !== undefined
          ? { mail_provider: data.mailProvider.trim() || null }
          : {}),
      },
    });

    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: userId,
        action: 'domain.metadata_updated',
        entity_type: 'domain',
        entity_id: updated.id,
      }),
    });

    return this.mapDomain(updated);
  }

  async removeDomain(domainId: string, userId: string) {
    let workspaceId: string | null = null;
    if (this.workspaceAccess) {
      workspaceId =
        (await this.workspaceAccess.getWorkspaceIdForDomain(
          userId,
          domainId,
        )) ?? (await this.workspaceAccess.ensurePersonalWorkspace(userId));
      const membership = await this.workspaceAccess.assertMembership(
        userId,
        workspaceId,
      );
      this.workspaceAccess.assertCanDelete(membership);
    }
    const existing = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        deleted_at: null,
        ...(workspaceId ? { workspace_id: workspaceId } : {}),
      },
    });
    if (!existing) {
      throw new NotFoundException('Managed domain not found.');
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.domains.update({
        where: { id: existing.id },
        data: { deleted_at: now },
      });
      await disableDeletedScopeDependents(
        tx,
        { domainIds: [existing.id] },
        now,
      );
    });

    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: userId,
        action: 'domain.removed',
        entity_type: 'domain',
        entity_id: existing.id,
        before: { name: existing.name },
      }),
    });

    return { removed: true as const };
  }

  async checkMonitoringEligibility(
    domainId: string,
    userId: string,
  ): Promise<{ eligible: true; domainId: string }> {
    await this.verificationService.assertDomainVerified(domainId, userId);
    return { eligible: true, domainId };
  }

  private mapDomain(
    row: {
      id: string;
      user_id: string | null;
      name: string;
      verified_at: Date | null;
      verification_status?: string;
      dns_provider: string | null;
      mail_provider: string | null;
      current_score: number | null;
      current_grade: string | null;
      created_at: Date;
    },
    recentScans?: Array<{
      id: string;
      score_total: number | null;
      grade: string | null;
      created_at: Date;
      findings: Array<{ id: string; title?: string; severity?: string }>;
      scan_checks: Array<{ status: string; details: unknown }>;
    }>,
    unreadAlerts?: Array<{ id: string }>,
  ) {
    const isVerified = row.verified_at !== null;
    const orderedScans = [...(recentScans ?? [])].reverse();
    const latestScan = (recentScans ?? []).at(0);
    // domains.current_* is never written by the scan/monitoring pipeline, so
    // the latest scored scan is the source of truth for score and grade.
    const latestScored = (recentScans ?? []).find(
      (scan) => scan.score_total !== null,
    );
    const dmarcCheck = latestScan?.scan_checks.at(0);
    const dmarcDetails =
      dmarcCheck?.details && typeof dmarcCheck.details === 'object'
        ? (dmarcCheck.details as Record<string, unknown>)
        : null;
    const dmarcEvidence =
      dmarcDetails?.evidence && typeof dmarcDetails.evidence === 'object'
        ? (dmarcDetails.evidence as Record<string, unknown>)
        : null;
    const dmarcTags =
      dmarcEvidence?.tags && typeof dmarcEvidence.tags === 'object'
        ? (dmarcEvidence.tags as Record<string, unknown>)
        : null;
    let dmarcPolicy: string | null = null;
    if (typeof dmarcEvidence?.policy === 'string') {
      dmarcPolicy = dmarcEvidence.policy;
    } else if (typeof dmarcTags?.p === 'string') {
      dmarcPolicy = dmarcTags.p;
    } else if (dmarcCheck) {
      dmarcPolicy = dmarcCheck.status;
    }

    return {
      id: row.id,
      userId: row.user_id,
      name: row.name,
      status: isVerified ? 'VERIFIED' : 'PENDING_VERIFICATION',
      verificationStatus:
        row.verification_status ?? (isVerified ? 'VERIFIED' : 'PENDING'),
      isVerified,
      verifiedAt: row.verified_at?.toISOString() ?? null,
      dnsProvider: row.dns_provider,
      mailProvider: row.mail_provider,
      currentScore: latestScored?.score_total ?? row.current_score,
      currentGrade: latestScored?.grade ?? row.current_grade,
      scoreTrend: orderedScans
        .filter((scan) => scan.score_total !== null)
        .map((scan) => ({
          score: scan.score_total,
          grade: scan.grade,
          scannedAt: scan.created_at.toISOString(),
        })),
      dmarcPolicy,
      urgentFixes: latestScan?.findings.length ?? 0,
      /** Top HIGH/CRITICAL findings of the latest scan (max 3) for dashboards. */
      urgentFindings: (latestScan?.findings ?? [])
        .filter((f) => typeof f.title === 'string')
        .slice(0, 3)
        .map((f) => ({
          id: f.id,
          title: f.title as string,
          severity: f.severity ?? null,
        })),
      unreadAlerts: unreadAlerts?.length ?? 0,
      createdAt: row.created_at.toISOString(),
    };
  }
}
