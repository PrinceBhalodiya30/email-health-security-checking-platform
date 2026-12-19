import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { Request } from 'express';
import { resolveIpHashSecret } from '../../../config/env.validation';
import { getRequestId } from '../../../common/context/request-context';
import { hashIp } from '../../auth/domain/auth.types';

/** Request-scoped metadata attached to admin audit rows. */
export interface AdminAuditContext {
  requestId?: string | null;
  actorIpHash?: string | null;
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * Builds the audit context for an admin write. The request id is read
 * defensively (a request-id middleware may or may not be installed); the IP is
 * only ever stored as an HMAC hash, like the auth audit rows.
 */
export function buildAuditContext(
  req: Pick<Request, 'headers' | 'ip'> | undefined,
  configService?: ConfigService,
): AdminAuditContext {
  if (!req) return {};
  // Prefer the id assigned by the request-context middleware; fall back to a
  // well-formed inbound header for callers outside that context.
  const header = req.headers?.['x-request-id'];
  const rawId = Array.isArray(header) ? header[0] : header;
  const requestId =
    getRequestId() ??
    (typeof rawId === 'string' && REQUEST_ID_PATTERN.test(rawId)
      ? rawId
      : null);

  let actorIpHash: string | null = null;
  if (configService && req.ip) {
    try {
      actorIpHash = hashIp(req.ip, resolveIpHashSecret(configService));
    } catch {
      actorIpHash = null;
    }
  }
  return { requestId, actorIpHash };
}

export interface AdminAuditInput {
  actorUserId: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
}

/** `data` for `audit_logs.create` including request id / ip hash when known. */
export function adminAuditData(
  input: AdminAuditInput,
  ctx?: AdminAuditContext,
): Prisma.audit_logsUncheckedCreateInput {
  return {
    actor_user_id: input.actorUserId,
    action: input.action,
    entity_type: input.entityType,
    entity_id: input.entityId ?? null,
    ...(input.before !== undefined ? { before: input.before } : {}),
    ...(input.after !== undefined ? { after: input.after } : {}),
    ...(ctx?.requestId ? { request_id: ctx.requestId } : {}),
    ...(ctx?.actorIpHash ? { actor_ip_hash: ctx.actorIpHash } : {}),
  };
}
