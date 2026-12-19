import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { AuditActionValue } from './audit-actions';
import { AuditActorType, withAuditContext } from './with-audit-context';

export interface AuditRecordInput {
  /** `null` for system / worker / webhook actions. */
  actorUserId?: string | null;
  actorIpHash?: string | null;
  action: AuditActionValue;
  entityType: string;
  entityId?: string | null;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
  /** Overrides the derived actor type (rare). */
  actorType?: AuditActorType;
  /** Overrides the context request id (rare). */
  requestId?: string | null;
}

/** Anything with `audit_logs`: the PrismaService or a `$transaction` client. */
export type AuditClient = Pick<Prisma.TransactionClient, 'audit_logs'>;

/**
 * Typed writer for `audit_logs`. Pass the transaction client when the audit
 * row must commit atomically with the business change; omit it for a
 * stand-alone write. `request_id` comes from the request/job context.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(input: AuditRecordInput, client?: AuditClient): Promise<void> {
    await (client ?? this.prisma).audit_logs.create({
      data: this.toRow(input),
    });
  }

  toRow(input: AuditRecordInput): Prisma.audit_logsUncheckedCreateInput {
    return withAuditContext({
      actor_user_id: input.actorUserId ?? null,
      actor_ip_hash: input.actorIpHash ?? null,
      action: input.action,
      entity_type: input.entityType,
      entity_id: input.entityId ?? null,
      ...(input.before !== undefined ? { before: input.before } : {}),
      ...(input.after !== undefined ? { after: input.after } : {}),
      ...(input.requestId ? { request_id: input.requestId } : {}),
      ...(input.actorType ? { actor_type: input.actorType } : {}),
    });
  }
}
