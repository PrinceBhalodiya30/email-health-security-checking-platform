import { PrismaService } from '../../../infrastructure/database/prisma.service';

/**
 * The open (not done, not cancelled) paid Done for You job for a domain, if any. Used to tag DNS
 * proposals and changes made while a job is running so staff and the handover can see them together.
 *
 * Best-effort metadata: a lookup failure returns null and must never block or fail a DNS operation.
 */
export async function openServiceJobIdForDomain(
  prisma: PrismaService,
  domainId: string,
): Promise<string | null> {
  try {
    const job = await prisma.service_jobs.findFirst({
      where: {
        domain_id: domainId,
        status: { notIn: ['DONE', 'CANCELED'] },
        orders: { status: { in: ['PAID', 'PARTIALLY_REFUNDED'] } },
      },
      orderBy: { created_at: 'desc' },
      select: { id: true },
    });
    return job?.id ?? null;
  } catch {
    return null;
  }
}
