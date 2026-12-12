import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import {
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { resolveIpHashSecret } from '../../../config/env.validation';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { PublicScanReportView } from '../../public-scans/domain/public-scan.entity';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { ScanClaimService } from './scan-claim.service';

export const SHARE_LINK_MAX_DAYS = 30;
const REVOKE_ACTION = 'scan.share_links_revoked';
const CREATE_ACTION = 'scan.share_link_created';

interface SharePayload {
  v: 1;
  /** scan id */
  s: string;
  /** expiry, epoch ms */
  e: number;
  /** issued-at, epoch ms */
  i: number;
}

export interface CreatedShareLink {
  token: string;
  /** Front-end path that renders the report. */
  path: string;
  expiresAt: string;
  expiresInDays: number;
}

/**
 * Time-limited, read-only report links for saved scans.
 *
 * Links are stateless HMAC-signed tokens (scan id + expiry), so no database
 * schema change is required. The signature key is derived from the server
 * secret. Revoking writes an audit_logs row; every link issued before that
 * moment stops working. Reports saved to a workspace stay available to their
 * owners without any link (they are persistent); a share link is how an
 * outsider, such as a developer or client, can view one for up to 30 days.
 */
@Injectable()
export class ShareLinkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly scanClaimService: ScanClaimService,
    // Required for injection: a module that forgot WorkspacesModule must fail at
    // boot, not silently run without workspace/role checks.
    private readonly workspaceAccess?: WorkspaceAccessService,
  ) {}

  /** Sharing sends data outside the workspace, so viewers may not do it. */
  private async assertMayShare(userId: string): Promise<void> {
    if (!this.workspaceAccess) return;
    const workspaceId =
      (await this.workspaceAccess.getActiveWorkspaceId(userId)) ??
      (await this.workspaceAccess.ensurePersonalWorkspace(userId));
    const membership = await this.workspaceAccess.assertMembership(
      userId,
      workspaceId,
    );
    this.workspaceAccess.assertCanOperate(membership);
  }

  async createShareLink(
    scanId: string,
    userId: string,
    expiresInDays: number = SHARE_LINK_MAX_DAYS,
    now: Date = new Date(),
  ): Promise<CreatedShareLink> {
    const days = Math.min(
      SHARE_LINK_MAX_DAYS,
      Math.max(1, Math.floor(expiresInDays)),
    );
    // Throws 404/403 unless the caller may view this saved report.
    await this.assertMayShare(userId);
    const report = await this.scanClaimService.getAuthenticatedScanReport(
      scanId,
      userId,
    );
    if (report.status === 'QUEUED' || report.status === 'RUNNING') {
      throw new NotFoundException(
        'The report is not ready to share until the scan finishes.',
      );
    }
    const payload: SharePayload = {
      v: 1,
      s: scanId,
      i: now.getTime(),
      e: now.getTime() + days * 86_400_000,
    };
    const token = this.sign(payload);
    await this.prisma.audit_logs.create({
      data: {
        actor_user_id: userId,
        action: CREATE_ACTION,
        entity_type: 'scan',
        entity_id: scanId,
        after: { expiresAt: new Date(payload.e).toISOString(), days },
      },
    });
    return {
      token,
      path: `/shared/${token}`,
      expiresAt: new Date(payload.e).toISOString(),
      expiresInDays: days,
    };
  }

  async revokeShareLinks(scanId: string, userId: string): Promise<void> {
    await this.assertMayShare(userId);
    await this.scanClaimService.getAuthenticatedScanReport(scanId, userId);
    await this.prisma.audit_logs.create({
      data: {
        actor_user_id: userId,
        action: REVOKE_ACTION,
        entity_type: 'scan',
        entity_id: scanId,
      },
    });
  }

  async getSharedReport(
    token: string,
    now: Date = new Date(),
  ): Promise<PublicScanReportView> {
    const payload = this.verify(token);
    if (!payload) {
      throw new NotFoundException('This report link is not valid.');
    }
    if (payload.e <= now.getTime()) {
      throw new GoneException(
        'This report link has expired. Ask the sender for a new one.',
      );
    }
    const revoked = await this.prisma.audit_logs.findFirst({
      where: {
        action: REVOKE_ACTION,
        entity_type: 'scan',
        entity_id: payload.s,
        created_at: { gte: new Date(payload.i) },
      },
      select: { id: true },
    });
    if (revoked) {
      throw new GoneException('This report link has been revoked.');
    }
    return this.scanClaimService.getReportForSharedScan(payload.s);
  }

  private key(): Buffer {
    const secret = resolveIpHashSecret(this.configService);
    return createHash('sha256').update(`share-link:v1:${secret}`).digest();
  }

  private sign(payload: SharePayload): string {
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString(
      'base64url',
    );
    const mac = createHmac('sha256', this.key())
      .update(body)
      .digest('base64url');
    return `${body}.${mac}`;
  }

  private verify(token: string): SharePayload | null {
    if (typeof token !== 'string' || token.length > 600) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, mac] = parts;
    const expected = createHmac('sha256', this.key())
      .update(body)
      .digest('base64url');
    const a = Buffer.from(mac);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    try {
      const parsed = JSON.parse(
        Buffer.from(body, 'base64url').toString('utf8'),
      ) as Partial<SharePayload>;
      if (
        parsed.v !== 1 ||
        typeof parsed.s !== 'string' ||
        typeof parsed.e !== 'number' ||
        typeof parsed.i !== 'number'
      ) {
        return null;
      }
      return parsed as SharePayload;
    } catch {
      return null;
    }
  }
}
