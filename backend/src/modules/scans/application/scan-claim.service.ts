import { timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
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
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';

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
    @Optional()
    private readonly workspaceAccess?: WorkspaceAccessService,
  ) {}

  async claimAnonymousScan(input: ClaimScanInput): Promise<ClaimScanResult> {
    if (this.workspaceAccess) {
      const workspaceId = await this.workspaceAccess.getActiveWorkspaceId(
        input.userId,
      );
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
          data: {
            actor_user_id: input.userId,
            actor_ip_hash: ipHash,
            action: 'scan.claim_rejected_already_owned',
            entity_type: 'scan',
            entity_id: scan.id,
          },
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
          data: {
            actor_user_id: input.userId,
            actor_ip_hash: ipHash,
            action: 'scan.claim_rejected_invalid_capability',
            entity_type: 'scan',
            entity_id: scan.id,
          },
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

      await tx.audit_logs.create({
        data: {
          actor_user_id: input.userId,
          actor_ip_hash: ipHash,
          action: 'scan.claimed',
          entity_type: 'scan',
          entity_id: scan.id,
          after: { normalizedDomain: scan.normalized_domain },
        },
      });

      return {
        scanId: scan.id,
        userId: input.userId,
        claimed: true,
        alreadyClaimed: false,
      };
    });
  }

  async listUserScans(userId: string, query: ListScanHistoryQueryDto) {
    let workspaceId: string | null = null;
    if (this.workspaceAccess) {
      workspaceId =
        (await this.workspaceAccess.getActiveWorkspaceId(userId)) ??
        (await this.workspaceAccess.ensurePersonalWorkspace(userId));
      await this.workspaceAccess.assertMembership(userId, workspaceId);
    }
    const where: Prisma.scansWhereInput = {
      ...(workspaceId
        ? {
            domains_scans_domain_idTodomains: {
              workspace_id: workspaceId,
              deleted_at: null,
            },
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
        canDelete:
          s.source !== 'MONITOR' &&
          s.monitoring_domains.length === 0 &&
          s.monitoring_history.length === 0,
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
      if (row.domain_id) {
        const domain = await this.prisma.domains.findFirst({
          where: {
            id: row.domain_id,
            workspace_id: workspaceId,
            deleted_at: null,
          },
          select: { id: true },
        });
        if (!domain) {
          throw new ForbiddenException('You do not have access to this scan.');
        }
      } else if (row.user_id !== userId) {
        throw new ForbiddenException('You do not have access to this scan.');
      }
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

      const domain = await tx.domains.findFirst({
        where: {
          id: domainId,
          user_id: userId,
          deleted_at: null,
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
          normalized_domain: true,
          source: true,
          monitoring_domains: { select: { id: true }, take: 1 },
          monitoring_history: { select: { id: true }, take: 1 },
          monitoring_findings: { select: { id: true }, take: 1 },
        },
      });

      if (!scan || scan.user_id !== userId) {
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
        data: {
          actor_user_id: userId,
          action: 'scan.deleted',
          entity_type: 'scan',
          entity_id: scanId,
          before: {
            domain: scan.normalized_domain,
            source: scan.source,
          } as Prisma.InputJsonValue,
        },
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

    if (baseline.user_id !== userId || target.user_id !== userId) {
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
