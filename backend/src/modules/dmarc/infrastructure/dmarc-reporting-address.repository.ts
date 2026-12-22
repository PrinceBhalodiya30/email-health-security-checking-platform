import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

@Injectable()
export class DmarcReportingAddressRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByDomain(domainId: string) {
    return this.prisma.dmarc_reporting_addresses.findUnique({
      where: { domain_id: domainId },
    });
  }

  findByAddress(reportingAddress: string) {
    return this.prisma.dmarc_reporting_addresses.findFirst({
      where: { reporting_address: reportingAddress },
      select: { domain_id: true },
    });
  }

  updateAddress(id: string, reportingAddress: string) {
    return this.prisma.dmarc_reporting_addresses.update({
      where: { id },
      data: { reporting_address: reportingAddress, updated_at: new Date() },
    });
  }

  create(input: {
    domainId: string;
    userId: string;
    localPart: string;
    reportingAddress: string;
  }) {
    return this.prisma.dmarc_reporting_addresses.create({
      data: {
        domain_id: input.domainId,
        user_id: input.userId,
        local_part: input.localPart,
        reporting_address: input.reportingAddress,
      },
    });
  }
}
