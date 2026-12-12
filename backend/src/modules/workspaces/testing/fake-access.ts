/* eslint-disable @typescript-eslint/require-await */
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  WorkspaceAccessService,
  WorkspaceRole,
} from '../application/workspace-access.service';

export interface FakeDomain {
  id: string;
  name: string;
  workspace_id: string;
  verification_status?: string;
  deleted_at?: Date | null;
  last_scan_id?: string | null;
}

/**
 * A real WorkspaceAccessService over a tiny in-memory model, so role and
 * workspace-isolation tests exercise the production authorisation code.
 * members: `${userId}` -> { workspaceId, role }
 */
export function fakeAccess(
  members: Record<string, { workspaceId: string; role: WorkspaceRole }[]>,
  domains: FakeDomain[],
) {
  const membership = (userId: string, workspaceId?: string) =>
    (members[userId] ?? []).find(
      (m) => !workspaceId || m.workspaceId === workspaceId,
    );
  const prisma = {
    workspace_memberships: {
      findFirst: jest.fn(
        async ({
          where,
        }: {
          where: { user_id: string; workspace_id?: string };
        }) => {
          const m = membership(where.user_id, where.workspace_id);
          return m
            ? {
                workspace_id: m.workspaceId,
                role: m.role,
                workspace: { id: m.workspaceId },
              }
            : null;
        },
      ),
    },
    users: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
        active_workspace_id: members[where.id]?.[0]?.workspaceId ?? null,
      })),
    },
    domains: {
      findFirst: jest.fn(
        async ({ where }: { where: { id?: string; workspace_id?: string } }) =>
          domains.find(
            (d) =>
              (!where.id || d.id === where.id) &&
              (!where.workspace_id || d.workspace_id === where.workspace_id) &&
              !d.deleted_at,
          ) ?? null,
      ),
    },
  } as unknown as PrismaService;
  return { access: new WorkspaceAccessService(prisma), accessPrisma: prisma };
}
