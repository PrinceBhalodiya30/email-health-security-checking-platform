import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  AuthenticatedTenantContext,
  TenantAccessDeniedError,
} from '../domain/fix-wizard.types';

export interface ReportHistoryFilter {
  domain?: string;
  fromDate?: Date;
  toDate?: Date;
  status?: 'QUEUED' | 'RUNNING' | 'COMPLETE' | 'PARTIAL' | 'FAILED';
  minScore?: number;
  maxScore?: number;
  sortBy?: 'createdAt' | 'scoreTotal' | 'domain' | 'status';
  sortOrder?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export interface ReportHistoryItem {
  scanId: string;
  domain: string;
  status: string;
  scoreTotal: number | null;
  scoreDelivery: number | null;
  scoreSecurity: number | null;
  grade: string | null;
  rulesVersion: string | null;
  createdAt: Date;
  completedAt: Date | null;
}

export interface ReportHistoryPage {
  items: ReportHistoryItem[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * Authenticated, tenant-isolated scan & report history service.
 * Must only be invoked by Phase 7/8 controllers protected by real auth & org guards.
 */
@Injectable()
export class ReportHistoryService {
  constructor(private readonly prisma: PrismaService) {}

  async listForTenant(
    tenant: AuthenticatedTenantContext | null | undefined,
    filter: ReportHistoryFilter = {},
  ): Promise<ReportHistoryPage> {
    if (!tenant?.userId) {
      throw new TenantAccessDeniedError();
    }

    const page = Math.max(1, filter.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, filter.pageSize ?? 20));
    const where: Prisma.scansWhereInput = {
      user_id: tenant.userId,
    };

    if (filter.domain) {
      where.normalized_domain = {
        equals: filter.domain.trim().toLowerCase(),
        mode: 'insensitive',
      };
    }

    if (filter.status) {
      where.status = filter.status;
    }

    if (filter.fromDate || filter.toDate) {
      where.created_at = {
        ...(filter.fromDate ? { gte: filter.fromDate } : {}),
        ...(filter.toDate ? { lte: filter.toDate } : {}),
      };
    }

    if (filter.minScore !== undefined || filter.maxScore !== undefined) {
      where.score_total = {
        ...(filter.minScore !== undefined ? { gte: filter.minScore } : {}),
        ...(filter.maxScore !== undefined ? { lte: filter.maxScore } : {}),
      };
    }

    const sortDir = filter.sortOrder === 'asc' ? 'asc' : 'desc';
    const orderBy: Prisma.scansOrderByWithRelationInput = this.resolveOrderBy(
      filter.sortBy,
      sortDir,
    );

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.scans.findMany({
        where,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          normalized_domain: true,
          status: true,
          score_total: true,
          score_delivery: true,
          score_security: true,
          grade: true,
          rules_version: true,
          created_at: true,
          completed_at: true,
        },
      }),
      this.prisma.scans.count({ where }),
    ]);

    return {
      items: rows.map((r) => ({
        scanId: r.id,
        domain: r.normalized_domain,
        status: r.status,
        scoreTotal: r.score_total,
        scoreDelivery: r.score_delivery,
        scoreSecurity: r.score_security,
        grade: r.grade,
        rulesVersion: r.rules_version,
        createdAt: r.created_at,
        completedAt: r.completed_at,
      })),
      total,
      page,
      pageSize,
    };
  }

  private resolveOrderBy(
    sortBy: ReportHistoryFilter['sortBy'],
    sortDir: 'asc' | 'desc',
  ): Prisma.scansOrderByWithRelationInput {
    switch (sortBy) {
      case 'scoreTotal':
        return { score_total: sortDir };
      case 'domain':
        return { normalized_domain: sortDir };
      case 'status':
        return { status: sortDir };
      default:
        return { created_at: sortDir };
    }
  }
}
