import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { detectProviderForDomain } from '../../domains/application/dns-provider-detection';

/** Read access to the `domains` rows the DMARC feature needs. */
@Injectable()
export class DmarcDomainRepository {
  constructor(private readonly prisma: PrismaService) {}

  findWorkspaceId(domainId: string) {
    return this.prisma.domains.findUnique({
      where: { id: domainId },
      select: { workspace_id: true },
    });
  }

  /** A not-deleted domain with its owner, used by inbound and reprocess paths. */
  findActive(domainId: string) {
    return this.prisma.domains.findFirst({
      where: { id: domainId, deleted_at: null },
      select: { id: true, user_id: true, name: true },
    });
  }

  findIdAndName(domainId: string) {
    return this.prisma.domains.findUnique({
      where: { id: domainId },
      select: { id: true, name: true },
    });
  }

  findName(domainId: string) {
    return this.prisma.domains.findUnique({
      where: { id: domainId },
      select: { name: true },
    });
  }

  findInWorkspace(domainId: string, workspaceId: string) {
    return this.prisma.domains.findFirst({
      where: { id: domainId, workspace_id: workspaceId, deleted_at: null },
      select: { id: true, name: true, workspace_id: true },
    });
  }

  findOwnedByUser(domainId: string, userId: string) {
    return this.prisma.domains.findFirst({
      where: { id: domainId, user_id: userId, deleted_at: null },
      select: { id: true, name: true },
    });
  }

  /** Stored provider wins, then the nameservers recorded by the latest scan. */
  async detectDnsProvider(domainId: string) {
    const stored = await this.prisma.domains.findUnique({
      where: { id: domainId },
      select: { dns_provider: true },
    });
    return detectProviderForDomain(this.prisma, {
      id: domainId,
      dns_provider: stored?.dns_provider ?? null,
    });
  }
}
