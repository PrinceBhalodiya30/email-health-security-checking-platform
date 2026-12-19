import { timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { hashIp, sha256Hex } from '../../auth/domain/auth.types';
import { ConfigService } from '@nestjs/config';
import { resolveIpHashSecret } from '../../../config/env.validation';
import { PublicScanReportView } from '../../public-scans/domain/public-scan.entity';
import {
  mapPrismaFindingToDomain,
  mapPrismaScanCheckToDomain,
  mapPrismaScanToDomain,
} from '../../public-scans/infrastructure/public-scan.prisma-mapper';
import { PublicScanReportResponseDto } from '../../public-scans/presentation/dto/public-scan-response.dto';
import { BasicRecommendationEngine } from '../../remediation/application/basic-recommendation.engine';
import { ListScanHistoryQueryDto } from '../presentation/dto/scans.dto';
import {
  WorkspaceAccessService,
  WorkspaceRole,
} from '../../workspaces/application/workspace-access.service';
import { withAuditContext } from '../../../common/audit/with-audit-context';

type ReportRow = Prisma.scansGetPayload<{
  include: {
    scan_results: true;
    scan_checks: true;
    findings: { include: { scan_checks: { select: { check_type: true } } } };
  };
}>;

export interface ClaimScanInput {
  scanId: string;
  capabilityToken: string;
  userId: string;
  clientIp: string;
}

export interface ClaimScanResult {
  scanId: string;
  userId: string;
  claimed: true;
  alreadyClaimed: boolean;
}

@Injectable()
export class ScanClaimService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly recommendationEngine: BasicRecommendationEngine,
    // Required for injection: a module that forgot WorkspacesModule must fail at
    // boot, not silently run without workspace/role checks.
    private readonly workspaceAccess?: WorkspaceAccessService,
  ) {}

  /**
   * Links a claimed scan to the managed domain of the same name in the given
   * workspace (if any) and refreshes that domain's latest score. Scans started
   * from inside the dashboard are public scans; without this link they would
   * never appear in scan history or update the domain.
   */
  private async linkClaimedScanToWorkspaceDomain(
    tx: Prisma.TransactionClient,
    scan: {
      id: string;
      domain_id: string | null;
      normalized_domain: string;
      status: string;
      score_total: number | null;
      grade: Prisma.domainsUncheckedUpdateInput['current_grade'] | null;
      completed_at?: Date | null;
    },
    workspaceId: string | null,
  ): Promise<void> {
    if (!workspaceId || scan.domain_id) return;
    const domain = await tx.domains.findFirst({
      where: {
        workspace_id: workspaceId,
        name: scan.normalized_domain,
        deleted_at: null,
      },
      select: { id: true, last_scanned_at: true },
    });
    if (!domain) return;

    await tx.scans.update({
      where: { id: scan.id },
      data: { domain_id: domain.id },
    });

    const hasResult =
      (scan.status === 'COMPLETE' || scan.status === 'PARTIAL') &&
      typeof scan.score_total === 'number';
    if (hasResult) {
      const scannedAt = scan.completed_at ?? new Date();
      if (!domain.last_scanned_at || domain.last_scanned_at <= scannedAt) {
        await tx.domains.update({
          where: { id: domain.id },
          data: {
            current_score: scan.score_total,
            current_grade: scan.grade,
            last_scan_id: scan.id,
            last_scanned_at: scannedAt,
          },
        });
      }
    }
  }

  async claimAnonymousScan(input: ClaimScanInput): Promise<ClaimScanResult> {
    let activeWorkspaceId: string | null = null;
    if (this.workspaceAccess) {
      const workspaceId = await this.workspaceAccess.getActiveWorkspaceId(
        input.userId,
      );
      activeWorkspaceId = workspaceId;
      if (workspaceId) {
        const membership = await this.workspaceAccess.assertMembership(
          input.userId,
          workspaceId,
        );
        this.workspaceAccess.assertCanOperate(membership);
      }
    }

    const rawToken = input.capabilityToken.trim();
    if (!rawToken || rawToken.length < 16) {
      throw new ForbiddenException('Invalid scan capability token.');
    }

    const ipSecret = resolveIpHashSecret(this.configService);
    const ipHash = hashIp(input.clientIp, ipSecret);
    const tokenHash = sha256Hex(rawToken);
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const scan = await tx.scans.findUnique({
        where: { id: input.scanId },
      });

      if (!scan) {
        throw new NotFoundException('Scan not found.');
      }

      // Idempotent retry if already claimed by the same user
      if (scan.user_id === input.userId) {
        await this.linkClaimedScanToWorkspaceDomain(
          tx,
          scan,
          activeWorkspaceId,
        );
        return {
          scanId: scan.id,
          userId: input.userId,
          claimed: true,
          alreadyClaimed: true,
        };
      }

      // Never allow reassigning a scan already owned by another user
      if (scan.user_id !== null) {
        await tx.audit_logs.create({
          data: withAuditContext({
            actor_user_id: input.userId,
            actor_ip_hash: ipHash,
            action: 'scan.claim_rejected_already_owned',
            entity_type: 'scan',
            entity_id: scan.id,
          }),
        });
        throw new ConflictException(
          'This scan has already been claimed by another account.',
        );
      }

      const hashMatches =
        scan.access_token_hash !== null &&
        scan.access_token_hash.length === tokenHash.length &&
        timingSafeEqual(
          Buffer.from(scan.access_token_hash),
          Buffer.from(tokenHash),
        );

      const isExpired =
        scan.expires_at !== null && scan.expires_at.getTime() <= now.getTime();
      const isRevoked = scan.access_revoked_at !== null;

      if (!hashMatches || isExpired || isRevoked) {
        await tx.audit_logs.create({
          data: withAuditContext({
            actor_user_id: input.userId,
            actor_ip_hash: ipHash,
            action: 'scan.claim_rejected_invalid_capability',
            entity_type: 'scan',
            entity_id: scan.id,
          }),
        });
        throw new ForbiddenException(
          'Invalid, expired, or revoked scan capability.',
        );
      }

      // Atomic claim: revoke anonymous capability, clear anonymous TTL, preserve evidence/timestamps
      const claimed = await tx.scans.updateMany({
        where: {
          id: scan.id,
          user_id: null,
          access_token_hash: tokenHash,
          access_revoked_at: null,
        },
        data: {
          user_id: input.userId,
          expires_at: null,
          access_revoked_at: now,
        },
      });

      if (claimed.count !== 1) {
        throw new ConflictException(
          'Concurrent claim detected; scan is no longer claimable.',
        );
      }

      await this.linkClaimedScanToWorkspaceDomain(tx, scan, activeWorkspaceId);

      await tx.audit_logs.create({
        data: withAuditContext({
          actor_user_id: input.userId,
          actor_ip_hash: ipHash,
          action: 'scan.claimed',
          entity_type: 'scan',
          entity_id: scan.id,
          after: { normalizedDomain: scan.normalized_domain },
        }),
      });

      return {
        scanId: scan.id,
        userId: input.userId,
        claimed: true,
        alreadyClaimed: false,
      };
    });
  }

  /**
   * One-off repair for scans claimed before dashboard scans were linked: link
   * the user's own unlinked scans to the same-named managed domain. Idempotent
   * and bounded, so it is cheap once everything is linked.
   */
  private async backfillUnlinkedScans(
    userId: string,
    workspaceId: string,
  ): Promise<void> {
    try {
      const domains = await this.prisma.domains.findMany({
        where: { workspace_id: workspaceId, deleted_at: null },
        select: { name: true },
      });
      if (domains.length === 0) return;
      const orphans = await this.prisma.scans.findMany({
        where: {
          user_id: userId,
          domain_id: null,
          normalized_domain: { in: domains.map((d) => d.name) },
        },
        orderBy: { created_at: 'asc' },
        take: 50,
        select: {
          id: true,
          domain_id: true,
          normalized_domain: true,
          status: true,
          score_total: true,
          grade: true,
          completed_at: true,
        },
      });
      for (const orphan of orphans) {
        await this.prisma.$transaction((tx) =>
          this.linkClaimedScanToWorkspaceDomain(tx, orphan, workspaceId),
        );
      }
    } catch {
      // Best-effort repair; never block the history list.
    }
  }

  private roleMayDeleteScan(
    role: WorkspaceRole | null,
    scan: { domain_id: string | null; user_id: string | null },
    userId: string,
  ): boolean {
    // Unlinked scans are private to their owner; no workspace role applies.
    if (!scan.domain_id || !role) return true;
    const canOperate = role !== 'VIEWER';
    const canAdmin = role === 'OWNER' || role === 'ADMIN';
    return scan.user_id === userId ? canOperate : canAdmin;
  }

  async listUserScans(userId: string, query: ListScanHistoryQueryDto) {
    let workspaceId: string | null = null;
    let isPersonal = true;
    let role: WorkspaceRole | null = null;
    if (this.workspaceAccess) {
      workspaceId =
        (await this.workspaceAccess.getActiveWorkspaceId(userId)) ??
        (await this.workspaceAccess.ensurePersonalWorkspace(userId));
      const membership = await this.workspaceAccess.assertMembership(
        userId,
        workspaceId,
      );
      isPersonal = membership.workspace?.workspace_type === 'PERSONAL';
      role = membership.role;
    }
    if (workspaceId) {
      await this.backfillUnlinkedScans(userId, workspaceId);
    }
    const where: Prisma.scansWhereInput = {
      ...(workspaceId
        ? {
            OR: [
              {
                domains_scans_domain_idTodomains: {
                  workspace_id: workspaceId,
                  deleted_at: null,
                },
              },
              // Own claimed scans not yet linked to a managed domain stay
              // visible (to be linked from history) in the PERSONAL workspace
              // only, so a client workspace shows nothing but its own domains.
              ...(isPersonal ? [{ domain_id: null, user_id: userId }] : []),
            ],
          }
        : { user_id: userId }),
      ...(query.domain?.trim()
        ? {
            normalized_domain: {
              contains: query.domain.trim().toLowerCase(),
              mode: 'insensitive',
            },
          }
        : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.grade ? { grade: query.grade } : {}),
    };

    if (query.from || query.to) {
      where.created_at = {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(query.to ? { lte: new Date(query.to) } : {}),
      };
    }

    const skip = (query.page - 1) * query.limit;
    const [items, total] = await Promise.all([
      this.prisma.scans.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip,
        take: query.limit,
        select: {
          id: true,
          user_id: true,
          normalized_domain: true,
          domain_id: true,
          source: true,
          status: true,
          score_total: true,
          score_delivery: true,
          score_security: true,
          grade: true,
          created_at: true,
          completed_at: true,
          monitoring_domains: {
            select: { id: true },
            take: 1,
          },
          monitoring_history: {
            select: { id: true },
            take: 1,
          },
        },
      }),
      this.prisma.scans.count({ where }),
    ]);

    return {
      items: items.map((s) => ({
        scanId: s.id,
        domain: s.normalized_domain,
        domainId: s.domain_id,
        source: s.source,
        // Mirrors deleteUserScan: not while monitoring references the scan, and
        // for a workspace-linked scan the caller's current role decides
        // (creator needs operate rights, a teammate's scan needs admin).
        canDelete:
          s.source !== 'MONITOR' &&
          s.monitoring_domains.length === 0 &&
          s.monitoring_history.length === 0 &&
          this.roleMayDeleteScan(role, s, userId),
        status: s.status,
        scoreTotal: s.score_total,
        scoreDelivery: s.score_delivery,
        scoreSecurity: s.score_security,
        grade: s.grade,
        createdAt: s.created_at.toISOString(),
        completedAt: s.completed_at?.toISOString() ?? null,
      })),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async getAuthenticatedScanReport(
    scanId: string,
    userId: string,
    level: 'view' | 'operate' = 'view',
  ): Promise<PublicScanReportView> {
    const row = await this.prisma.scans.findUnique({
      where: { id: scanId },
      include: {
        scan_results: true,
        scan_checks: { orderBy: { check_type: 'asc' } },
        findings: {
          orderBy: { created_at: 'asc' },
          include: { scan_checks: { select: { check_type: true } } },
        },
      },
    });

    if (!row?.user_id) {
      throw new NotFoundException('Claimed scan not found.');
    }

    if (this.workspaceAccess) {
      const workspaceId =
        (await this.workspaceAccess.getActiveWorkspaceId(userId)) ??
        (await this.workspaceAccess.ensurePersonalWorkspace(userId));
      await this.workspaceAccess.assertMembership(userId, workspaceId);
      // Access follows membership of the domain's own workspace, so deep links
      // work even when another workspace is currently active.
      await this.workspaceAccess.assertScanAccess(row, userId, level);
    } else if (row.user_id !== userId) {
      throw new ForbiddenException('You do not have access to this scan.');
    }

    return this.buildReportFromRow(row);
  }

  /**
   * Report for a validated share link. Authorisation is the signed, unexpired,
   * unrevoked link itself (checked by ShareLinkService), so no user session is
   * involved. Only claimed scans can be shared.
   */
  async getReportForSharedScan(scanId: string): Promise<PublicScanReportView> {
    const row = await this.prisma.scans.findUnique({
      where: { id: scanId },
      include: {
        scan_results: true,
        scan_checks: { orderBy: { check_type: 'asc' } },
        findings: {
          orderBy: { created_at: 'asc' },
          include: { scan_checks: { select: { check_type: true } } },
        },
      },
    });
    if (!row?.user_id) {
      throw new NotFoundException('Report not found.');
    }
    return this.buildReportFromRow(row);
  }

  private buildReportFromRow(row: ReportRow): PublicScanReportView {
    const checks = row.scan_checks.map(mapPrismaScanCheckToDomain);
    const findings = row.findings.map(mapPrismaFindingToDomain);
    const summaryRaw = row.scan_results?.summary;
    const summary =
      summaryRaw && typeof summaryRaw === 'object' && !Array.isArray(summaryRaw)
        ? (summaryRaw as Record<string, unknown>)
        : null;

    const recommendations = this.recommendationEngine.generate(
      checks.map((c) => ({
        checkType: c.checkType,
        status: c.status,
        observedValue: c.observedValue,
        summary: c.summary,
        recommendationCode: c.recommendationCode,
        evidence: c.evidenceSummary,
      })),
      findings,
    );

    return PublicScanReportResponseDto.fromDomain(
      mapPrismaScanToDomain(row),
      checks,
      findings,
      recommendations,
      summary,
    );
  }

  async linkScanToManagedDomain(
    scanId: string,
    domainId: string,
    userId: string,
  ): Promise<{ scanId: string; domainId: string; linked: true }> {
    return this.prisma.$transaction(async (tx) => {
      const scan = await tx.scans.findUnique({ where: { id: scanId } });
      if (!scan?.user_id) {
        throw new NotFoundException('Claimed scan not found.');
      }

      if (scan.user_id !== userId) {
        throw new ForbiddenException('Insufficient permissions.');
      }

      const activeWorkspaceId = this.workspaceAccess
        ? await this.workspaceAccess.getActiveWorkspaceId(userId)
        : null;
      if (this.workspaceAccess && activeWorkspaceId) {
        // Linking writes to the workspace's domain: viewers must not do it.
        const membership = await this.workspaceAccess.assertMembership(
          userId,
          activeWorkspaceId,
        );
        this.workspaceAccess.assertCanOperate(membership);
      }
      const domain = await tx.domains.findFirst({
        where: {
          id: domainId,
          deleted_at: null,
          ...(activeWorkspaceId
            ? { workspace_id: activeWorkspaceId }
            : { user_id: userId }),
        },
      });

      if (!domain) {
        throw new NotFoundException('Managed domain not found.');
      }

      if (domain.name.toLowerCase() !== scan.normalized_domain.toLowerCase()) {
        throw new BadRequestException(
          'Scan domain does not match the selected managed domain.',
        );
      }

      if (scan.domain_id === domain.id) {
        return { scanId: scan.id, domainId: domain.id, linked: true };
      }

      if (scan.domain_id !== null) {
        throw new ConflictException('Scan is already linked to a domain.');
      }

      await tx.scans.update({
        where: { id: scan.id },
        data: { domain_id: domain.id },
      });

      return { scanId: scan.id, domainId: domain.id, linked: true };
    });
  }

  async deleteUserScan(scanId: string, userId: string) {
    return this.prisma.$transaction(async (tx) => {
      const scan = await tx.scans.findUnique({
        where: { id: scanId },
        select: {
          id: true,
          user_id: true,
          domain_id: true,
          normalized_domain: true,
          source: true,
          monitoring_domains: { select: { id: true }, take: 1 },
          monitoring_history: { select: { id: true }, take: 1 },
          monitoring_findings: { select: { id: true }, take: 1 },
        },
      });

      if (!scan) {
        throw new NotFoundException('Scan not found.');
      }

      if (scan.domain_id && this.workspaceAccess) {
        // A scan linked to a workspace domain is governed by the caller's
        // CURRENT role in that workspace, even for the scan's own creator: a
        // member later demoted to VIEWER (or removed) must not delete it.
        // The creator needs operate rights; teammates' scans need admin.
        await this.workspaceAccess.assertScanAccess(
          scan,
          userId,
          scan.user_id === userId ? 'operate' : 'admin',
        );
      } else if (scan.user_id !== userId) {
        throw new NotFoundException('Scan not found.');
      }

      if (
        scan.source === 'MONITOR' ||
        scan.monitoring_domains.length > 0 ||
        scan.monitoring_history.length > 0 ||
        scan.monitoring_findings.length > 0
      ) {
        throw new ConflictException(
          'Monitoring scans and baseline scans cannot be deleted while referenced by continuous monitoring.',
        );
      }

      await Promise.all([
        tx.domains.updateMany({
          where: { last_scan_id: scanId },
          data: { last_scan_id: null },
        }),
        tx.report_domains.updateMany({
          where: { scan_id: scanId },
          data: { scan_id: null },
        }),
        tx.test_emails.updateMany({
          where: { scan_id: scanId },
          data: { scan_id: null },
        }),
        tx.service_jobs.updateMany({
          where: { before_scan_id: scanId },
          data: { before_scan_id: null },
        }),
        tx.service_jobs.updateMany({
          where: { after_scan_id: scanId },
          data: { after_scan_id: null },
        }),
        tx.alerts.updateMany({
          where: { related_scan_id: scanId },
          data: { related_scan_id: null },
        }),
      ]);

      await tx.scans.delete({
        where: { id: scanId },
      });

      await tx.audit_logs.create({
        data: withAuditContext({
          actor_user_id: userId,
          action: 'scan.deleted',
          entity_type: 'scan',
          entity_id: scanId,
          before: {
            domain: scan.normalized_domain,
            source: scan.source,
          },
        }),
      });

      return { scanId, deleted: true };
    });
  }

  async compareUserScans(
    baselineScanId: string,
    targetScanId: string,
    userId: string,
  ) {
    if (baselineScanId === targetScanId) {
      throw new BadRequestException('Select two different scans to compare.');
    }

    const rows = await this.prisma.scans.findMany({
      where: {
        id: { in: [baselineScanId, targetScanId] },
      },
      include: {
        scan_checks: { orderBy: { check_type: 'asc' } },
        findings: {
          orderBy: { created_at: 'asc' },
          include: { scan_checks: { select: { check_type: true } } },
        },
      },
    });

    const baseline = rows.find((r) => r.id === baselineScanId);
    const target = rows.find((r) => r.id === targetScanId);

    if (!baseline || !target) {
      throw new NotFoundException('One or both scans were not found.');
    }

    if (this.workspaceAccess) {
      await this.workspaceAccess.assertScanAccess(baseline, userId, 'view');
      await this.workspaceAccess.assertScanAccess(target, userId, 'view');
    } else if (baseline.user_id !== userId || target.user_id !== userId) {
      throw new ForbiddenException('You do not have access to both scans.');
    }

    if (
      baseline.normalized_domain.toLowerCase() !==
      target.normalized_domain.toLowerCase()
    ) {
      throw new BadRequestException(
        'Scans must belong to the same domain to compare.',
      );
    }

    const scoreDelta = (
      nextVal: number | null,
      prevVal: number | null,
    ): number | null => {
      if (typeof nextVal !== 'number' || typeof prevVal !== 'number') {
        return null;
      }
      return nextVal - prevVal;
    };

    const findingKey = (f: {
      title: string;
      scan_checks?: { check_type: string } | null;
    }) =>
      `${(f.scan_checks?.check_type ?? '').toUpperCase()}::${f.title.trim().toLowerCase()}`;

    const mapFinding = (f: (typeof baseline.findings)[number]) => ({
      id: f.id,
      title: f.title,
      severity: f.severity,
      detail: f.detail,
      checkType: f.scan_checks?.check_type ?? null,
    });

    const baselineMap = new Map(
      baseline.findings.map((f) => [findingKey(f), f]),
    );
    const targetMap = new Map(target.findings.map((f) => [findingKey(f), f]));

    const resolved = baseline.findings
      .filter((f) => !targetMap.has(findingKey(f)))
      .map(mapFinding);
    const added = target.findings
      .filter((f) => !baselineMap.has(findingKey(f)))
      .map(mapFinding);
    const unchanged = target.findings
      .filter((f) => baselineMap.has(findingKey(f)))
      .map(mapFinding);

    const checkOrder = [
      'MX',
      'SPF',
      'DKIM',
      'DMARC',
      'MTA_STS',
      'TLS_RPT',
      'BIMI',
      'DNSSEC',
      'DOMAIN_EXPIRY',
      'REGISTRAR_LOCK',
      'BLOCKLIST',
      'LOOKALIKE',
    ];
    const baselineChecks = new Map(
      baseline.scan_checks.map((c) => [c.check_type, c]),
    );
    const targetChecks = new Map(
      target.scan_checks.map((c) => [c.check_type, c]),
    );
    const allTypes = Array.from(
      new Set([...baselineChecks.keys(), ...targetChecks.keys()]),
    ).sort((a, b) => {
      const ia = checkOrder.indexOf(a);
      const ib = checkOrder.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });

    const checkMatrix = allTypes.map((checkType) => {
      const bCheck = baselineChecks.get(checkType);
      const tCheck = targetChecks.get(checkType);
      const baselineStatus = bCheck?.status ?? null;
      const targetStatus = tCheck?.status ?? null;
      return {
        checkType,
        baselineStatus,
        targetStatus,
        baselineScore: bCheck?.score ?? null,
        targetScore: tCheck?.score ?? null,
        changed: baselineStatus !== targetStatus,
      };
    });

    const toSummary = (s: typeof baseline) => ({
      scanId: s.id,
      domain: s.normalized_domain,
      status: s.status,
      source: s.source,
      scoreTotal: s.score_total,
      scoreDelivery: s.score_delivery,
      scoreSecurity: s.score_security,
      grade: s.grade,
      createdAt: s.created_at.toISOString(),
      completedAt: s.completed_at?.toISOString() ?? null,
    });

    return {
      domain: target.normalized_domain,
      baseline: toSummary(baseline),
      target: toSummary(target),
      deltas: {
        total: scoreDelta(target.score_total, baseline.score_total),
        delivery: scoreDelta(target.score_delivery, baseline.score_delivery),
        security: scoreDelta(target.score_security, baseline.score_security),
      },
      findingsDiff: {
        resolved,
        added,
        unchanged,
      },
      checkMatrix,
    };
  }
}
