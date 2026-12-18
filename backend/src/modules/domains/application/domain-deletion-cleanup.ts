import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

export interface DeletionScope {
  /** Domains being soft-deleted. */
  domainIds?: string[];
  /** Workspace being soft-deleted (also revokes its Cloudflare connections). */
  workspaceId?: string;
}

/**
 * Stops everything that keeps acting on behalf of a soft-deleted domain or
 * workspace: hosted DNS TXT records, DMARC reporting addresses, public report
 * share links, open DNS-fix proposals and (workspace only) Cloudflare tokens.
 *
 * Rows are disabled / revoked / closed, never deleted, so history is kept.
 * Idempotent. Must run inside the same transaction as the soft delete.
 */
export async function disableDeletedScopeDependents(
  tx: Tx,
  scope: DeletionScope,
  now: Date,
): Promise<void> {
  const byDomain: { domain_id: { in: string[] } } | undefined = scope.domainIds
    ?.length
    ? { domain_id: { in: scope.domainIds } }
    : undefined;
  const byWorkspace = scope.workspaceId
    ? { workspace_id: scope.workspaceId }
    : undefined;
  const where = byWorkspace ?? byDomain;
  if (!where) return;

  await tx.hosted_dns_records.updateMany({
    where: { ...where, disabled_at: null },
    data: { disabled_at: now, updated_at: now },
  });
  await tx.report_share_links.updateMany({
    where: { ...where, revoked_at: null },
    data: { revoked_at: now },
  });
  await tx.dns_fix_proposals.updateMany({
    where: { ...where, status: { in: ['REQUESTED', 'PROPOSED'] } },
    data: {
      status: 'CLOSED',
      result_note: 'Domain or workspace deleted.',
      updated_at: now,
    },
  });
  // dmarc_reporting_addresses has no workspace column: go through the domain.
  await tx.dmarc_reporting_addresses.updateMany({
    where: byWorkspace
      ? { domains: { workspace_id: scope.workspaceId }, active: true }
      : { ...byDomain, active: true },
    data: { active: false, updated_at: now },
  });
  if (scope.workspaceId) {
    await tx.cloudflare_connections.updateMany({
      where: { workspace_id: scope.workspaceId, status: 'ACTIVE' },
      data: { status: 'REVOKED', revoked_at: now },
    });
  }
}
