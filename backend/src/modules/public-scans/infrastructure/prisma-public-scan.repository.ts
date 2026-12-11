import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { PublicScanRecord } from '../domain/public-scan.entity';
import {
  CreateAnonymousScanInput,
  PublicScanRepositoryPort,
  PublicScanWithReportData,
  QueuedScanSummary,
} from '../domain/public-scan.repository.port';
import {
  mapPrismaFindingToDomain,
  mapPrismaScanCheckToDomain,
  mapPrismaScanToDomain,
} from './public-scan.prisma-mapper';

@Injectable()
export class PrismaPublicScanRepository implements PublicScanRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async createAnonymousScan(
    input: CreateAnonymousScanInput,
  ): Promise<PublicScanRecord> {
    const created = await this.prisma.scans.create({
      data: {
        user_id: null,
        domain_id: null,
        normalized_domain: input.normalizedDomain,
        source: 'WEB',
        status: 'QUEUED',
        requester_ip_hash: input.requesterIpHash,
        access_token_hash: input.accessTokenHash,
        correlation_id: input.correlationId,
        expires_at: input.expiresAt,
      },
    });

    return mapPrismaScanToDomain(created);
  }

  async findById(scanId: string): Promise<PublicScanRecord | null> {
    const row = await this.prisma.scans.findUnique({
      where: { id: scanId },
    });
    return row ? mapPrismaScanToDomain(row) : null;
  }

  async findWithReportById(
    scanId: string,
  ): Promise<PublicScanWithReportData | null> {
    const row = await this.prisma.scans.findUnique({
      where: { id: scanId },
      include: {
        scan_results: true,
        scan_checks: {
          orderBy: { check_type: 'asc' },
        },
        findings: {
          orderBy: { created_at: 'asc' },
          include: {
            scan_checks: {
              select: { check_type: true },
            },
          },
        },
      },
    });

    if (!row) {
      return null;
    }

    const summaryRaw = row.scan_results?.summary;
    const summary =
      summaryRaw && typeof summaryRaw === 'object' && !Array.isArray(summaryRaw)
        ? (summaryRaw as Record<string, unknown>)
        : null;

    return {
      scan: mapPrismaScanToDomain(row),
      checks: row.scan_checks.map(mapPrismaScanCheckToDomain),
      findings: row.findings.map(mapPrismaFindingToDomain),
      summary,
    };
  }

  async revokeAccessToken(scanId: string): Promise<void> {
    await this.prisma.scans.updateMany({
      where: { id: scanId, access_revoked_at: null },
      data: { access_revoked_at: new Date() },
    });
  }

  async countActiveAnonymousScansByIpHash(ipHash: string): Promise<number> {
    return this.prisma.scans.count({
      where: {
        user_id: null,
        requester_ip_hash: ipHash,
        status: { in: ['QUEUED', 'RUNNING'] },
        expires_at: { gt: new Date() },
      },
    });
  }

  /**
   * Only scans that have not finished can be failed. A COMPLETE/PARTIAL scan
   * whose BullMQ job later times out or is retried must keep its results.
   */
  async markFailed(scanId: string, failureReason: string): Promise<void> {
    await this.prisma.scans.updateMany({
      where: { id: scanId, status: { in: ['QUEUED', 'RUNNING'] } },
      data: {
        status: 'FAILED',
        failure_reason: failureReason,
        completed_at: new Date(),
      },
    });
  }

  async markRunning(
    scanId: string,
    allowResumeRunning = false,
  ): Promise<Date | null> {
    const allowedStatuses: Array<'QUEUED' | 'RUNNING'> = allowResumeRunning
      ? ['QUEUED', 'RUNNING']
      : ['QUEUED'];
    const leaseStartedAt = new Date();

    const result = await this.prisma.scans.updateMany({
      where: {
        id: scanId,
        status: { in: allowedStatuses },
        OR: [{ expires_at: null }, { expires_at: { gt: new Date() } }],
      },
      data: {
        status: 'RUNNING',
        started_at: leaseStartedAt,
      },
    });

    return result.count > 0 ? leaseStartedAt : null;
  }

  async markPartialOrchestrationComplete(
    scanId: string,
    rulesVersion: string,
    reason: string,
    expectedStartedAt: Date,
  ): Promise<boolean> {
    const result = await this.prisma.scans.updateMany({
      where: {
        id: scanId,
        status: 'RUNNING',
        started_at: expectedStartedAt,
      },
      data: {
        status: 'PARTIAL',
        rules_version: rulesVersion,
        failure_reason: reason,
        completed_at: new Date(),
      },
    });

    return result.count > 0;
  }

  async recoverStaleScans(
    staleMinutes: number,
    batchSize: number,
  ): Promise<number> {
    const cutoff = new Date(Date.now() - staleMinutes * 60 * 1000);
    const staleRows = await this.prisma.scans.findMany({
      where: {
        OR: [
          { status: 'QUEUED', created_at: { lt: cutoff } },
          { status: 'RUNNING', started_at: { lt: cutoff } },
        ],
      },
      select: { id: true },
      take: batchSize,
      orderBy: { created_at: 'asc' },
    });

    if (staleRows.length === 0) {
      return 0;
    }

    const result = await this.prisma.scans.updateMany({
      where: {
        id: { in: staleRows.map((row) => row.id) },
        status: { in: ['QUEUED', 'RUNNING'] },
      },
      data: {
        status: 'FAILED',
        failure_reason: 'Scan timed out or failed to start; please retry',
        completed_at: new Date(),
      },
    });

    return result.count;
  }

  async findQueuedScansOlderThan(
    minutes: number,
    batchSize: number,
  ): Promise<QueuedScanSummary[]> {
    const cutoff = new Date(Date.now() - minutes * 60 * 1000);
    const rows = await this.prisma.scans.findMany({
      where: { status: 'QUEUED', created_at: { lt: cutoff } },
      select: {
        id: true,
        normalized_domain: true,
        correlation_id: true,
        created_at: true,
      },
      take: batchSize,
      orderBy: { created_at: 'asc' },
    });
    return rows.map((row) => ({
      id: row.id,
      normalizedDomain: row.normalized_domain,
      correlationId: row.correlation_id,
      createdAt: row.created_at,
    }));
  }

  async deleteExpiredAnonymousScans(batchSize: number): Promise<number> {
    const expired = await this.prisma.scans.findMany({
      where: {
        user_id: null,
        status: { not: 'RUNNING' },
        expires_at: { lt: new Date() },
      },
      select: { id: true },
      take: batchSize,
      orderBy: { expires_at: 'asc' },
    });

    if (expired.length === 0) {
      return 0;
    }

    const result = await this.prisma.scans.deleteMany({
      where: {
        id: { in: expired.map((row) => row.id) },
        user_id: null,
        status: { not: 'RUNNING' },
      },
    });

    return result.count;
  }
}
