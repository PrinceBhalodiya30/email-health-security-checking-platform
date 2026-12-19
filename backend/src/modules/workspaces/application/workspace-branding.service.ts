import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { WorkspaceAccessService } from './workspace-access.service';
import { Branding, BrandingInput, normaliseBranding } from './branding';
import { withAuditContext } from '../../../common/audit/with-audit-context';

/** Per-workspace brand settings (4.4). Any member may read; OWNER/ADMIN edit. */
@Injectable()
export class WorkspaceBrandingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: WorkspaceAccessService,
  ) {}

  async get(userId: string, workspaceId: string): Promise<Branding> {
    await this.access.assertMembership(userId, workspaceId);
    return this.read(workspaceId);
  }

  /** No membership check: callers must already have authorised access. */
  async read(workspaceId: string): Promise<Branding> {
    const ws = await this.prisma.workspaces.findFirst({
      where: { id: workspaceId, deleted_at: null },
      select: {
        brand_company_name: true,
        brand_logo_url: true,
        brand_color: true,
        brand_report_footer: true,
      },
    });
    if (!ws) throw new NotFoundException('Workspace not found.');
    return {
      companyName: ws.brand_company_name,
      logoUrl: ws.brand_logo_url,
      brandColor: ws.brand_color,
      reportFooter: ws.brand_report_footer,
    };
  }

  async update(
    userId: string,
    workspaceId: string,
    input: BrandingInput,
  ): Promise<Branding> {
    const membership = await this.access.assertMembership(userId, workspaceId);
    this.access.assertCanAdmin(membership);
    const next = normaliseBranding(input);
    const before = await this.read(workspaceId);
    await this.prisma.$transaction([
      this.prisma.workspaces.update({
        where: { id: workspaceId },
        data: {
          brand_company_name: next.companyName,
          brand_logo_url: next.logoUrl,
          brand_color: next.brandColor,
          brand_report_footer: next.reportFooter,
          updated_at: new Date(),
        },
      }),
      this.prisma.audit_logs.create({
        data: withAuditContext({
          actor_user_id: userId,
          action: 'workspace.branding_updated',
          entity_type: 'workspace',
          entity_id: workspaceId,
          before: { ...before },
          after: { ...next },
        }),
      }),
    ]);
    return next;
  }
}
