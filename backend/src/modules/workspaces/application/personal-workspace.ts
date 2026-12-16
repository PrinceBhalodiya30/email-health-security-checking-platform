import { Prisma } from '@prisma/client';

/** The Prisma delegates the personal-workspace helper needs. */
export type PersonalWorkspaceClient = Pick<
  Prisma.TransactionClient,
  | 'workspace_memberships'
  | 'workspaces'
  | 'users'
  | 'domains'
  | 'scans'
  | '$executeRaw'
>;

export interface EnsurePersonalWorkspaceOptions {
  /**
   * Make the PERSONAL workspace the user's active workspace when it has to be
   * created. Invitation acceptance passes false so the invited workspace stays
   * active for the immediate redirect.
   */
  activate: boolean;
}

/**
 * Guarantees the user owns exactly one PERSONAL workspace and returns its id.
 *
 * Every user needs one so they can always manage their own domains, scans and
 * monitoring, even when they were first invited into somebody else's workspace
 * (possibly as a read-only VIEWER). Must run inside a transaction: the
 * transaction-scoped advisory lock stops two concurrent requests from each
 * creating a personal workspace for the same user.
 */
export async function ensurePersonalWorkspaceInTx(
  tx: PersonalWorkspaceClient,
  userId: string,
  options: EnsurePersonalWorkspaceOptions,
): Promise<string> {
  const find = () =>
    tx.workspace_memberships.findFirst({
      where: {
        user_id: userId,
        role: 'OWNER',
        workspace: { workspace_type: 'PERSONAL', deleted_at: null },
      },
      select: { workspace_id: true },
    });

  const existing = await find();
  if (existing) return existing.workspace_id;

  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`personal-workspace:${userId}`}))`;
  const raced = await find();
  if (raced) return raced.workspace_id;

  const user = await tx.users.findUnique({
    where: { id: userId },
    select: { name: true },
  });
  if (!user) throw new Error('User not found.');

  const workspace = await tx.workspaces.create({
    data: {
      name: user.name?.trim() || 'Personal workspace',
      workspace_type: 'PERSONAL',
      created_by_user_id: userId,
      members: { create: { user_id: userId, role: 'OWNER' } },
    },
  });
  if (options.activate) {
    await tx.users.update({
      where: { id: userId },
      data: { active_workspace_id: workspace.id },
    });
  }
  // Domains saved before workspaces existed belong to the personal workspace.
  await tx.domains.updateMany({
    where: { user_id: userId, workspace_id: null },
    data: { workspace_id: workspace.id },
  });
  return workspace.id;
}

/**
 * True when the user already keeps something of their own in their personal
 * workspace: a managed domain, or a claimed scan that is not tied to a
 * workspace domain. Monitoring needs a domain, so it is covered by domains.
 */
async function hasOwnWorkspaceData(
  tx: PersonalWorkspaceClient,
  userId: string,
  personalWorkspaceId: string,
): Promise<boolean> {
  const domains = await tx.domains.count({
    where: { workspace_id: personalWorkspaceId, deleted_at: null },
  });
  if (domains > 0) return true;
  const scans = await tx.scans.count({
    where: { user_id: userId, domain_id: null },
  });
  return scans > 0;
}

/**
 * Chooses the workspace a new sign-in starts in, and guarantees the user's
 * PERSONAL workspace exists (including for users first invited into someone
 * else's workspace).
 *
 * - No active workspace, or a stale one (left, deleted): PERSONAL.
 * - Active workspace where the user can operate (OWNER/ADMIN/MEMBER): kept.
 * - Active workspace where the user is a read-only VIEWER: PERSONAL when the
 *   user has data of their own there (so they can keep managing it); otherwise
 *   the VIEWER workspace is kept, because that is where their data is and an
 *   empty personal workspace would just be a dead end. The UI still offers a
 *   one-click switch, and switching is always possible.
 */
export async function selectLoginWorkspaceInTx(
  tx: PersonalWorkspaceClient,
  user: { id: string; active_workspace_id: string | null },
): Promise<string> {
  const personalId = await ensurePersonalWorkspaceInTx(tx, user.id, {
    activate: false,
  });

  let targetId = personalId;
  if (user.active_workspace_id) {
    const active = await tx.workspace_memberships.findFirst({
      where: {
        user_id: user.id,
        workspace_id: user.active_workspace_id,
        workspace: { deleted_at: null },
      },
      select: { role: true },
    });
    if (active) {
      const keep =
        active.role !== 'VIEWER' ||
        !(await hasOwnWorkspaceData(tx, user.id, personalId));
      if (keep) targetId = user.active_workspace_id;
    }
  }
  if (targetId !== user.active_workspace_id) {
    await tx.users.update({
      where: { id: user.id },
      data: { active_workspace_id: targetId },
    });
  }
  return targetId;
}
