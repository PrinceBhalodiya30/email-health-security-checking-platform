import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

/** True when a write failed on a unique constraint (Prisma P2002). */
export function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

export type NewDmarcImport = Prisma.dmarc_report_importsUncheckedCreateInput;

const DAY_MS = 24 * 60 * 60 * 1000;

/** `dmarc_report_imports`: the durable queue-state record of every uploaded report. */
@Injectable()
export class DmarcImportRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByHash(domainId: string, sha256: string) {
    return this.prisma.dmarc_report_imports.findFirst({
      where: { domain_id: domainId, sha256 },
      select: {
        id: true,
        status: true,
        error_code: true,
        error_detail: true,
        received_at: true,
        processed_at: true,
      },
    });
  }

  findWinnerByHash(domainId: string, sha256: string) {
    return this.prisma.dmarc_report_imports.findFirst({
      where: { domain_id: domainId, sha256 },
      select: { id: true, received_at: true },
    });
  }

  countManualSince(domainId: string, since: Date) {
    return this.prisma.dmarc_report_imports.count({
      where: {
        domain_id: domainId,
        source: 'MANUAL_UPLOAD',
        received_at: { gte: since },
      },
    });
  }

  create(data: NewDmarcImport) {
    return this.prisma.dmarc_report_imports.create({ data });
  }

  /**
   * Re-checks the daily cap under a per-domain advisory lock so concurrent
   * manual uploads cannot both pass a count-then-insert check.
   */
  createManualUnderDailyLimit(
    data: NewDmarcImport,
    domainId: string,
    dailyLimit: number,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'dmarc_upload:' + domainId}))`;
      const recentLocked = await tx.dmarc_report_imports.count({
        where: {
          domain_id: domainId,
          source: 'MANUAL_UPLOAD',
          received_at: { gte: new Date(Date.now() - DAY_MS) },
        },
      });
      if (recentLocked >= dailyLimit) {
        return { limitReached: true as const };
      }
      const created = await tx.dmarc_report_imports.create({ data });
      return { limitReached: false as const, created };
    });
  }

  findById(importId: string) {
    return this.prisma.dmarc_report_imports.findUnique({
      where: { id: importId },
    });
  }

  findForRetry(importId: string) {
    return this.prisma.dmarc_report_imports.findUnique({
      where: { id: importId },
      select: { id: true, status: true, domain_id: true, user_id: true },
    });
  }

  /** Atomically FAILED -> QUEUED so a double click cannot enqueue twice. */
  claimFailedForRetry(importId: string) {
    return this.prisma.dmarc_report_imports.updateMany({
      where: { id: importId, status: 'FAILED' },
      data: {
        status: 'QUEUED',
        error_code: null,
        error_detail: null,
        processed_at: null,
        processing_started_at: null,
      },
    });
  }

  /**
   * Imports left RECEIVED/QUEUED/PROCESSING longer than `minCutoff`. Pending
   * rows age from receipt; PROCESSING rows age from the moment a worker picked
   * them up (falling back to receipt for rows that predate the column), so a
   * slow but healthy import is not re-enqueued.
   */
  findStuck(minCutoff: Date, take: number) {
    return this.prisma.dmarc_report_imports.findMany({
      where: {
        OR: [
          {
            status: { in: ['RECEIVED', 'QUEUED'] },
            received_at: { lt: minCutoff },
          },
          {
            status: 'PROCESSING',
            OR: [
              { processing_started_at: { lt: minCutoff } },
              {
                processing_started_at: null,
                received_at: { lt: minCutoff },
              },
            ],
          },
        ],
      },
      orderBy: { received_at: 'asc' },
      take,
      select: {
        id: true,
        domain_id: true,
        user_id: true,
        status: true,
        received_at: true,
        processing_started_at: true,
      },
    });
  }

  markStuckTimedOut(importId: string) {
    return this.prisma.dmarc_report_imports.update({
      where: { id: importId },
      data: {
        status: 'FAILED',
        error_code: 'STUCK_TIMEOUT',
        error_detail:
          'The report was not processed in time. Upload it again to retry.',
        processed_at: new Date(),
      },
    });
  }

  markQueued(importId: string) {
    return this.prisma.dmarc_report_imports.update({
      where: { id: importId },
      data: { status: 'QUEUED', processing_started_at: null },
    });
  }

  markProcessing(importId: string) {
    return this.prisma.dmarc_report_imports.update({
      where: { id: importId },
      data: { status: 'PROCESSING', processing_started_at: new Date() },
    });
  }

  markFailed(importId: string, errorCode: string, errorDetail: string) {
    return this.prisma.dmarc_report_imports.update({
      where: { id: importId },
      data: {
        status: 'FAILED',
        error_code: errorCode,
        error_detail: errorDetail,
      },
    });
  }

  markDuplicate(importId: string, duplicateOfId: string | null) {
    return this.prisma.dmarc_report_imports.update({
      where: { id: importId },
      data: {
        status: 'DUPLICATE',
        ...(duplicateOfId ? { duplicate_of_id: duplicateOfId } : {}),
        processed_at: new Date(),
        error_code: null,
        error_detail: null,
      },
    });
  }

  markProcessed(importId: string) {
    return this.prisma.dmarc_report_imports.update({
      where: { id: importId },
      data: {
        status: 'PROCESSED',
        processed_at: new Date(),
        error_code: null,
        error_detail: null,
      },
    });
  }

  touchProcessedAt(importId: string) {
    return this.prisma.dmarc_report_imports.update({
      where: { id: importId },
      data: { processed_at: new Date() },
    });
  }

  listForDomain(domainId: string) {
    return this.prisma.dmarc_report_imports.findMany({
      where: { domain_id: domainId },
      orderBy: { received_at: 'desc' },
      take: 100,
      select: {
        id: true,
        status: true,
        original_name: true,
        source: true,
        error_code: true,
        error_detail: true,
        received_at: true,
        processed_at: true,
      },
    });
  }

  groupProcessedDomains(domainId?: string) {
    return this.prisma.dmarc_report_imports.groupBy({
      by: ['domain_id'],
      where: {
        status: 'PROCESSED',
        ...(domainId ? { domain_id: domainId } : {}),
      },
      orderBy: { domain_id: 'asc' },
      take: 500,
    });
  }

  private reprocessPending(domainId: string, requestedBefore: Date) {
    return {
      domain_id: domainId,
      status: 'PROCESSED' as const,
      processed_at: { lt: requestedBefore },
    };
  }

  /** Processed imports not yet re-parsed in this reprocess run. */
  findReprocessBatch(domainId: string, requestedBefore: Date, take: number) {
    return this.prisma.dmarc_report_imports.findMany({
      where: this.reprocessPending(domainId, requestedBefore),
      orderBy: { processed_at: 'asc' },
      take,
      select: { id: true, original_name: true, storage_key: true },
    });
  }

  countReprocessPending(domainId: string, requestedBefore: Date) {
    return this.prisma.dmarc_report_imports.count({
      where: this.reprocessPending(domainId, requestedBefore),
    });
  }

  findExpired(take: number) {
    return this.prisma.dmarc_report_imports.findMany({
      where: { expires_at: { lt: new Date() } },
      select: { id: true, storage_key: true, domain_id: true },
      take,
    });
  }

  deleteByIds(ids: string[]) {
    return this.prisma.dmarc_report_imports.deleteMany({
      where: { id: { in: ids } },
    });
  }

  aggregateProcessed(domainId: string) {
    return this.prisma.dmarc_report_imports.aggregate({
      where: { domain_id: domainId, status: 'PROCESSED' },
      _min: { received_at: true },
      _max: { received_at: true },
      _count: { _all: true },
    });
  }
}
