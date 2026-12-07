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
    organisationId: string;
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
        organisation_id: input.organisationId,
        name: normalized,
        deleted_at: null,
      },
    });
    if (existing) {
      throw new ConflictException(
        `Domain ${normalized} is already managed in this organisation.`,
      );
    }

    const claimedElsewhere = await this.prisma.domains.findFirst({
      where: {
        name: normalized,
        deleted_at: null,
        verified_at: { not: null },
        organisation_id: { not: input.organisationId },
      },
      select: { id: true },
    });
    if (claimedElsewhere) {
      throw new ConflictException(
        `Domain ${normalized} is already verified by another organisation.`,
      );
    }

    const created = await this.prisma.domains.create({
      data: {
        organisation_id: input.organisationId,
        user_id: input.userId,
        name: normalized,
        dns_provider: input.dnsProvider?.trim() || null,
        mail_provider: input.mailProvider?.trim() || null,
      },
    });

    await this.prisma.audit_logs.create({
      data: {
        actor_user_id: input.userId,
        organisation_id: input.organisationId,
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
    organisationId: string,
    { page, limit }: { page: number; limit: number } = { page: 1, limit: 20 },
  ) {
    const where = { organisation_id: organisationId, deleted_at: null };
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

  async getDomain(domainId: string, organisationId: string) {
    const row = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        organisation_id: organisationId,
        deleted_at: null,
      },
      include: {
        scans_scans_domain_id_organisation_idTodomains: {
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
      recentScans: row.scans_scans_domain_id_organisation_idTodomains.map(
        (s) => ({
          scanId: s.id,
          status: s.status,
          scoreTotal: s.score_total,
          grade: s.grade,
          createdAt: s.created_at.toISOString(),
        }),
      ),
    };
  }

  async updateDomainMetadata(
    domainId: string,
    organisationId: string,
    userId: string,
    data: { dnsProvider?: string; mailProvider?: string },
  ) {
    const existing = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        organisation_id: organisationId,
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
        organisation_id: organisationId,
        action: 'domain.metadata_updated',
        entity_type: 'domain',
        entity_id: updated.id,
      },
    });

    return this.mapDomain(updated);
  }

  async removeDomain(domainId: string, organisationId: string, userId: string) {
    const existing = await this.prisma.domains.findFirst({
      where: {
        id: domainId,
        organisation_id: organisationId,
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
        organisation_id: organisationId,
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
    organisationId: string,
  ): Promise<{ eligible: true; domainId: string }> {
    await this.verificationService.assertDomainVerified(
      domainId,
      organisationId,
    );
    return { eligible: true, domainId };
  }

  private mapDomain(row: {
    id: string;
    organisation_id: string;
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
      organisationId: row.organisation_id,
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
