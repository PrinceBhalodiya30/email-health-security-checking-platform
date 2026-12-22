import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import type { DmarcReadinessStatus } from '../domain/dmarc-readiness';

@Injectable()
export class DmarcReadinessRepository {
  constructor(private readonly prisma: PrismaService) {}

  findLatestStatus(domainId: string) {
    return this.prisma.dmarc_readiness_snapshots.findFirst({
      where: { domain_id: domainId },
      orderBy: { computed_at: 'desc' },
      select: { status: true },
    });
  }

  createSnapshot(input: {
    domainId: string;
    status: DmarcReadinessStatus;
    coverageStart: Date | null;
    coverageEnd: Date | null;
    identifiedSenders: number;
    passingSenders: number;
    failingSenders: number;
    unknownSenders: number;
    details: Prisma.InputJsonValue;
  }) {
    return this.prisma.dmarc_readiness_snapshots.create({
      data: {
        domain_id: input.domainId,
        status: input.status,
        coverage_start: input.coverageStart,
        coverage_end: input.coverageEnd,
        identified_senders: input.identifiedSenders,
        passing_senders: input.passingSenders,
        failing_senders: input.failingSenders,
        unknown_senders: input.unknownSenders,
        details: input.details,
      },
    });
  }
}
