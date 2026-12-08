import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DomainValidatorService } from '../../../common/domain/domain-validator.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { DomainVerificationService } from './domain-verification.service';

@Injectable()
export class DomainsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly domainValidator: DomainValidatorService,
    private readonly verificationService: DomainVerificationService,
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

    const existing = await this.prisma.domains.findFirst({
      where: {
        user_id: input.userId,
        name: normalized,
        deleted_at: null,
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
        user_id: { not: input.userId },
      },
      select: { id: true },
    });
    if (claimedElsewhere) {
      throw new ConflictException(
        `Domain ${normalized} is already verified by another account.`,
      );
    }

    const created = await this.prisma.domains.create({
      data: {
        user_id: input.userId,
        name: normalized,
        dns_provider: input.dnsProvider?.trim() || null,
        mail_provider: input.mailProvider?.trim() || null,
      },
    });

    await this.prisma.audit_logs.create({
      data: {
        actor_user_id: input.userId,
        action: 'domain.added',
        entity_type: 'domain',
        entity_id: created.id,
        after: { name: created.name },
      },
    });

    return {
      ...this.mapDomain(created),
      enteredDomain: input.rawDomain,
    };
  }

  async listDomains(
    userId: string,
    pagination?: { page: number; limit: number },
  ) {
    const page = pagination?.page ?? 1;
    const limit = pagination?.limit ?? 20;
    const where = { user_id: userId, deleted_at: null };
    const [rows, total] = await Promise.all([
      this.prisma.domains.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.domains.count({ where }),
    ]);
    return { items: rows.map((r) => this.mapDomain(r)), total, page, limit };
  }

  async getDomain(domainId: string, userId: string) {
    const row = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        user_id: userId,
        deleted_at: null,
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

    return {
      ...this.mapDomain(row),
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
    const existing = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        user_id: userId,
        deleted_at: null,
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
      data: {
        actor_user_id: userId,
        action: 'domain.metadata_updated',
        entity_type: 'domain',
        entity_id: updated.id,
      },
    });

    return this.mapDomain(updated);
  }

  async removeDomain(domainId: string, userId: string) {
    const existing = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        user_id: userId,
        deleted_at: null,
      },
    });
    if (!existing) {
      throw new NotFoundException('Managed domain not found.');
    }

    await this.prisma.domains.update({
      where: { id: existing.id },
      data: { deleted_at: new Date() },
    });

    await this.prisma.audit_logs.create({
      data: {
        actor_user_id: userId,
        action: 'domain.removed',
        entity_type: 'domain',
        entity_id: existing.id,
        before: { name: existing.name },
      },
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

  private mapDomain(row: {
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
  }) {
    const isVerified = row.verified_at !== null;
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
      currentScore: row.current_score,
      currentGrade: row.current_grade,
      createdAt: row.created_at.toISOString(),
    };
  }
}
