import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { NotificationsService } from './notifications.service';

export interface WorkspaceAlertInput {
  workspaceId: string;
  domainId: string;
  type:
    | 'DNS_FIX_PROPOSED'
    | 'DNS_FIX_APPLIED'
    | 'DNS_CHANGE_VERIFICATION_FAILED'
    | 'DMARC_READY_TO_ENFORCE'
    | 'SENDER_FAILING'
    | 'DELIVERY_FAILURE'
    | 'SPOOFING_ATTEMPT';
  severity: 'LOW' | 'MEDIUM' | 'HIGH';
  title: string;
  body: string;
  recommendedAction: string;
  payload: Prisma.InputJsonObject;
  /** Same seed => same alert (deduplicated per recipient). */
  dedupeSeed: string;
}

/**
 * Raises one alert per workspace OWNER/ADMIN and dispatches the configured
 * notifications. Each per-admin alert is marked `recipientScope: 'USER'` so that
 * dispatch emails only that alert's own user (otherwise every admin would get one
 * email per admin-alert). Failures are logged and swallowed: a notification problem must
 * never undo or fail the operation that triggered it (a DNS change, DMARC processing).
 */
@Injectable()
export class WorkspaceAlertsService {
  private readonly logger = new Logger(WorkspaceAlertsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  async notifyAdmins(input: WorkspaceAlertInput): Promise<void> {
    const approvers = await this.prisma.workspace_memberships.findMany({
      where: {
        workspace_id: input.workspaceId,
        role: { in: ['OWNER', 'ADMIN'] },
      },
      select: { user_id: true },
    });
    for (const a of approvers) {
      try {
        const alert = await this.prisma.alerts.create({
          data: {
            user_id: a.user_id,
            domain_id: input.domainId,
            category: 'MONITORING',
            type: input.type,
            severity: input.severity,
            lifecycle_status: 'OPEN',
            title: input.title,
            body: input.body,
            recommended_action: input.recommendedAction,
            payload: { ...input.payload, recipientScope: 'USER' },
            dedupe_key: createHash('sha256')
              .update(`${input.type}:${input.dedupeSeed}:${a.user_id}`)
              .digest('hex'),
          },
        });
        await this.notifications.dispatchAlertNotifications(alert.id);
      } catch (e) {
        if (
          e instanceof Prisma.PrismaClientKnownRequestError &&
          e.code === 'P2002'
        ) {
          continue; // already raised for this recipient
        }
        this.logger.warn(
          `Could not notify workspace admin: ${e instanceof Error ? e.message : 'unknown'}`,
        );
      }
    }
  }
}
