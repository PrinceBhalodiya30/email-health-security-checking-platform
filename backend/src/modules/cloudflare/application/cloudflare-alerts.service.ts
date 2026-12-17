import { Injectable } from '@nestjs/common';
import { WorkspaceAlertsService } from '../../notifications/application/workspace-alerts.service';

export type { WorkspaceAlertInput } from '../../notifications/application/workspace-alerts.service';

/** Cloudflare's name for the shared workspace alert raiser; kept so existing imports stay valid. */
@Injectable()
export class CloudflareAlertsService extends WorkspaceAlertsService {}
