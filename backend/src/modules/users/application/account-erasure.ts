import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { disableDeletedScopeDependents } from '../../domains/application/domain-deletion-cleanup';
import { withAuditContext } from '../../../common/audit/with-audit-context';

type Tx = Prisma.TransactionClient;

export interface AccountErasureResult {
  /** False when the account was already deleted (idempotent no-op). */
  erased: boolean;
  deletedAt: Date;
}

/**
 * The single implementation of "delete my account", used by both
 * DELETE /users/me and DELETE /auth/me so the two can never diverge again.
 *
 * Business rules (documented decisions):
 * - Personal data is anonymised in place (the row is kept because audit logs,
 *   scans and orders reference it with restrictive foreign keys), credentials
 *   and secrets are deleted, sessions are revoked.
 * - Data that only this user could access is soft-deleted: their personal
 *   workspace and domains, and client workspaces where they are the only member.
 * - Financial / legally required records are kept: orders, payments,
 *   subscriptions and `users.stripe_customer_id` (the link used to reconcile
 *   them with Stripe). Deleting the customer inside Stripe is an external step.
 * - Data a team still depends on is NOT removed. A sole OWNER of a workspace
 *   that still has other members must transfer ownership first (409), and
 *   domains in workspaces that continue to exist stay in place.
 * - The last platform admin cannot delete their account (409).
 * Must run inside a transaction.
 */
export async function eraseUserAccount(
  tx: Tx,
  userId: string,
  now: Date = new Date(),
  /** Set when an admin performs the erasure; defaults to the user themself. */
  actorUserId: string = userId,
): Promise<AccountErasureResult> {
  const user = await tx.users.findFirst({
    where: { id: userId, deleted_at: null },
    select: { id: true, email: true, role: true },
  });
  if (!user) {
    return { erased: false, deletedAt: now };
  }

  // Serialise with admin role changes so two concurrent actions cannot both
  // remove the last admin.
  if (user.role === 'ADMIN') {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin-role-change'))`;
    const otherAdmins = await tx.users.count({
      where: {
        role: 'ADMIN',
        deleted_at: null,
        status: 'ACTIVE',
        id: { not: userId },
      },
    });
    if (otherAdmins === 0) {
      throw new ConflictException(
        'You are the last platform admin. Promote another admin before deleting this account.',
      );
    }
  }

  const memberships = await tx.workspace_memberships.findMany({
    where: { user_id: userId, workspace: { deleted_at: null } },
    select: {
      role: true,
      workspace_id: true,
      workspace: { select: { workspace_type: true } },
    },
  });

  const workspacesToDelete: string[] = [];
  for (const membership of memberships) {
    const others = await tx.workspace_memberships.findMany({
      where: {
        workspace_id: membership.workspace_id,
        user_id: { not: userId },
      },
      select: { role: true },
    });
    if (others.length === 0) {
      workspacesToDelete.push(membership.workspace_id);
      continue;
    }
    const soleOwner =
      membership.role === 'OWNER' && !others.some((o) => o.role === 'OWNER');
    if (soleOwner && membership.workspace.workspace_type !== 'PERSONAL') {
      throw new ConflictException(
        'You are the only owner of a workspace that still has members. Transfer ownership or remove the members before deleting your account.',
      );
    }
  }

  // Personal workspaces created by the user that they are no longer a member
  // of (defensive: membership rows are removed below).
  const ownedPersonal = await tx.workspaces.findMany({
    where: {
      created_by_user_id: userId,
      workspace_type: 'PERSONAL',
      deleted_at: null,
    },
    select: { id: true },
  });
  for (const w of ownedPersonal) {
    if (!workspacesToDelete.includes(w.id)) {
      workspacesToDelete.push(w.id);
    }
  }

  // Every live domain in a workspace being deleted goes with it, whoever added
  // it (a former member's domain must not stay live inside a deleted workspace).
  const doomedDomains = await tx.domains.findMany({
    where: {
      deleted_at: null,
      workspace_id: { in: workspacesToDelete },
    },
    select: { id: true },
  });
  const doomedDomainIds = doomedDomains.map((d) => d.id);

  if (doomedDomainIds.length > 0) {
    await tx.domains.updateMany({
      where: { id: { in: doomedDomainIds } },
      data: { deleted_at: now, updated_at: now },
    });
    await tx.monitoring_domains.updateMany({
      where: { domain_id: { in: doomedDomainIds } },
      data: {
        active: false,
        status: 'PAUSED',
        suspended_at: now,
        suspended_reason: 'ACCOUNT_DELETED',
      },
    });
  }

  if (workspacesToDelete.length > 0) {
    await tx.workspaces.updateMany({
      where: { id: { in: workspacesToDelete } },
      data: { deleted_at: now, updated_at: now },
    });
    for (const workspaceId of workspacesToDelete) {
      await disableDeletedScopeDependents(tx, { workspaceId }, now);
    }
  }
  if (doomedDomainIds.length > 0) {
    await disableDeletedScopeDependents(
      tx,
      { domainIds: doomedDomainIds },
      now,
    );
  }

  // Invitations this user sent must stop working once they are gone.
  await tx.workspace_invitations.updateMany({
    where: { invited_by_user_id: userId, status: 'PENDING' },
    data: { status: 'REVOKED', revoked_at: now, updated_at: now },
  });
  await tx.workspace_memberships.deleteMany({ where: { user_id: userId } });

  // Secrets and credentials: notification preferences and sign-in tokens.
  await tx.notification_preferences.deleteMany({ where: { user_id: userId } });
  // Tokens can be tied to the user id, the email, or both (invite flows).
  await tx.magic_link_tokens.deleteMany({
    where: { OR: [{ user_id: userId }, { email: user.email }] },
  });
  // Delivery logs and test mail keep the recipient/sender address; scrub it
  // (the rows stay for delivery statistics and audit references).
  await tx.notification_logs.updateMany({
    where: { user_id: userId },
    data: {
      email: `deleted+${userId}@deleted.invalid`,
      provider_message_id: null,
      error: null,
    },
  });
  await tx.test_emails.updateMany({
    where: { user_id: userId },
    data: { from_address: null, subject: null },
  });
  // Raw message headers expose sender addresses and IPs: scrub them, keep the
  // parsed authentication verdicts (spf/dkim/dmarc) for statistics.
  await tx.email_headers.updateMany({
    where: { test_emails: { user_id: userId } },
    data: {
      raw: null,
      raw_purged_at: now,
      parsed: {},
      received_chain: Prisma.DbNull,
      return_path: null,
      sending_ip: null,
    },
  });
  await tx.sessions.updateMany({
    where: { user_id: userId, revoked_at: null },
    data: { revoked_at: now },
  });

  await tx.users.update({
    where: { id: userId },
    data: {
      deleted_at: now,
      email: `deleted+${userId}@deleted.invalid`,
      name: null,
      company_name: null,
      google_sub: null,
      linnworks_account_ref: null,
      is_linnworks_client: false,
      marketing_opt_in: false,
      active_workspace_id: null,
      updated_at: now,
    },
  });

  await tx.audit_logs.create({
    data: withAuditContext({
      actor_user_id: actorUserId,
      action: 'user.account_deleted',
      entity_type: 'user',
      entity_id: userId,
      after: {
        deletionType: 'SOFT_DELETE_ANONYMISED',
        deletedAt: now.toISOString(),
        deletedByAdmin: actorUserId !== userId,
        domainsRemoved: doomedDomainIds.length,
        workspacesRemoved: workspacesToDelete.length,
      },
    }),
  });

  return { erased: true, deletedAt: now };
}
