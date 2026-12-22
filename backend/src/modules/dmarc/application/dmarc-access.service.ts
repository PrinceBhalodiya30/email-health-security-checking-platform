import { Injectable, NotFoundException } from '@nestjs/common';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { DmarcDomainRepository } from '../infrastructure/dmarc-domain.repository';

/** Who may touch which domain's DMARC data, and whether continuous DMARC is a paid capability they have. */
@Injectable()
export class DmarcAccessService {
  constructor(
    private readonly domains: DmarcDomainRepository,
    // Required for injection: a module that forgot WorkspacesModule must fail at
    // boot, not silently run without workspace/role checks.
    private readonly workspaceAccess?: WorkspaceAccessService,
    // Required for injection: continuous DMARC processing is a paid (Protect) capability.
    private readonly entitlements?: EntitlementsService,
  ) {}

  /**
   * Resolves the domain for a signed-in user, enforcing workspace membership
   * (and operator rights when `requireWrite`). Throws 404 for anything the user
   * cannot see, so domain existence is not leaked.
   */
  async assertDomain(domainId: string, userId: string, requireWrite = false) {
    if (this.workspaceAccess) {
      const workspaceId = await this.workspaceAccess.getWorkspaceIdForDomain(
        userId,
        domainId,
      );
      if (!workspaceId) {
        throw new NotFoundException('Managed domain not found.');
      }
      const membership = await this.workspaceAccess.assertMembership(
        userId,
        workspaceId,
      );
      if (requireWrite) {
        this.workspaceAccess.assertCanOperate(membership);
      }
      const domain = await this.domains.findInWorkspace(domainId, workspaceId);
      if (!domain) {
        throw new NotFoundException('Managed domain not found.');
      }
      return domain;
    }

    const domain = await this.domains.findOwnedByUser(domainId, userId);
    if (!domain) throw new NotFoundException('Managed domain not found.');
    return domain;
  }

  /** Fails closed: without the entitlement service the paid feature is not available. */
  async isContinuousDmarcEntitled(domainId: string): Promise<boolean> {
    if (!this.entitlements) return false;
    const workspaceId =
      await this.entitlements.getWorkspaceIdForDomain(domainId);
    if (!workspaceId) return false;
    return (
      await this.entitlements.canProcessContinuousDmarc(workspaceId, domainId)
    ).allowed;
  }
}
