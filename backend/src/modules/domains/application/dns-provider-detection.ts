import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  detectDnsProvider,
  DnsProviderDetection,
  nameserversFromSummary,
} from '../../remediation/application/dns-provider-guides';

/**
 * Detects who hosts a domain's DNS: the provider name saved on the domain wins, then the
 * nameservers recorded by the latest scan. Shared by every "change a DNS record" guide so
 * ownership and DMARC setup always agree.
 */
export async function detectProviderForDomain(
  prisma: Pick<PrismaService, 'scans'>,
  domain: { id: string; dns_provider: string | null },
): Promise<DnsProviderDetection> {
  const latest = await prisma.scans.findFirst({
    where: { domain_id: domain.id, scan_results: { isNot: null } },
    orderBy: { created_at: 'desc' },
    select: { scan_results: { select: { summary: true } } },
  });
  return detectDnsProvider({
    storedProvider: domain.dns_provider,
    nameservers: nameserversFromSummary(latest?.scan_results?.summary),
  });
}
