/* eslint-disable @typescript-eslint/require-await */
import { createHash } from 'node:crypto';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

export type Role = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
type Row = Record<string, unknown>;
type Where = Record<string, unknown> | undefined;

export interface StoreUser extends Row {
  id: string;
  email: string;
  name: string | null;
  active_workspace_id: string | null;
}
export interface StoreWorkspace extends Row {
  id: string;
  name: string;
  workspace_type: 'PERSONAL' | 'CLIENT';
  deleted_at: Date | null;
}
export interface StoreMember extends Row {
  id: string;
  workspace_id: string;
  user_id: string;
  role: Role;
  joined_at: Date;
}
export interface StoreInvite extends Row {
  id: string;
  workspace_id: string;
  invited_email: string;
  role: Role;
  status: string;
  token_hash: string;
  expires_at: Date;
}

/** Scalar, `{ not }` and `{ in }` filters; relation filters are handled by callers. */
function matches(row: Row, where: Where): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key] ?? null;
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      const filter = cond as { not?: unknown; in?: unknown[] };
      if ('not' in filter) return value !== (filter.not ?? null);
      if (Array.isArray(filter.in)) return filter.in.includes(value);
      return true;
    }
    return value === cond;
  });
}

/**
 * A small stateful in-memory model of users, workspaces, memberships,
 * invitations, domains, scans and monitors, so journeys run through the real
 * WorkspaceAccessService, WorkspacesService, DomainsService, ScanClaimService
 * and MonitoringService instead of mocking the authorisation gate.
 */
export function makeWorkspaceStore() {
  const users: StoreUser[] = [];
  const workspaces: StoreWorkspace[] = [];
  const members: StoreMember[] = [];
  const invites: StoreInvite[] = [];
  const domains: Row[] = [];
  const scans: Row[] = [];
  const monitors: Row[] = [];
  const auditLogs: Row[] = [];
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}-${++seq}`;

  const wsOf = (workspaceId: unknown) =>
    workspaces.find((w) => w.id === workspaceId);
  const withWorkspace = (m: StoreMember | undefined) =>
    m ? { ...m, workspace: wsOf(m.workspace_id) } : null;

  const prisma: Record<string, unknown> = {};
  Object.assign(prisma, {
    $executeRaw: jest.fn(async () => 1),
    $transaction: jest.fn((cb: (client: unknown) => Promise<unknown>) =>
      cb(prisma),
    ),
    audit_logs: {
      create: jest.fn(async ({ data }: { data: Row }) => {
        auditLogs.push(data);
        return data;
      }),
    },
    users: {
      findUnique: jest.fn(
        async ({ where }: { where: { id: string } }) =>
          users.find((u) => u.id === where.id) ?? null,
      ),
      update: jest.fn(
        async ({ where, data }: { where: { id: string }; data: Row }) => {
          const user = users.find((u) => u.id === where.id);
          if (!user) throw new Error('user not found');
          Object.assign(user, data);
          return user;
        },
      ),
    },
    workspaces: {
      create: jest.fn(
        async ({
          data,
        }: {
          data: {
            name: string;
            workspace_type: 'PERSONAL' | 'CLIENT';
            members: { create: { user_id: string; role: Role } };
          };
        }) => {
          const ws: StoreWorkspace = {
            id: nextId('ws'),
            name: data.name,
            workspace_type: data.workspace_type,
            deleted_at: null,
          };
          workspaces.push(ws);
          members.push({
            id: nextId('m'),
            workspace_id: ws.id,
            user_id: data.members.create.user_id,
            role: data.members.create.role,
            joined_at: new Date(1_000 + seq),
          });
          return ws;
        },
      ),
    },
    workspace_memberships: {
      findFirst: jest.fn(
        async ({
          where,
        }: {
          where: {
            user_id: string;
            workspace_id?: string;
            role?: Role;
            workspace?: { workspace_type?: string };
          };
        }) =>
          withWorkspace(
            members
              .filter(
                (m) =>
                  m.user_id === where.user_id &&
                  (!where.workspace_id ||
                    m.workspace_id === where.workspace_id) &&
                  (!where.role || m.role === where.role) &&
                  (!where.workspace?.workspace_type ||
                    wsOf(m.workspace_id)?.workspace_type ===
                      where.workspace.workspace_type) &&
                  wsOf(m.workspace_id)?.deleted_at === null,
              )
              .sort((a, b) => a.joined_at.getTime() - b.joined_at.getTime())[0],
          ),
      ),
      findUnique: jest.fn(
        async ({
          where,
        }: {
          where: {
            workspace_id_user_id: { workspace_id: string; user_id: string };
          };
        }) =>
          members.find(
            (m) =>
              m.workspace_id === where.workspace_id_user_id.workspace_id &&
              m.user_id === where.workspace_id_user_id.user_id,
          ) ?? null,
      ),
      findMany: jest.fn(async ({ where }: { where: { user_id: string } }) =>
        members
          .filter(
            (m) =>
              m.user_id === where.user_id &&
              wsOf(m.workspace_id)?.deleted_at === null,
          )
          .map((m) => withWorkspace(m))
          .sort((a, b) =>
            (a?.workspace?.workspace_type ?? '').localeCompare(
              b?.workspace?.workspace_type ?? '',
            ),
          ),
      ),
      create: jest.fn(
        async ({
          data,
        }: {
          data: { workspace_id: string; user_id: string; role: Role };
        }) => {
          const member: StoreMember = {
            ...data,
            id: nextId('m'),
            joined_at: new Date(2_000 + seq),
          };
          members.push(member);
          return member;
        },
      ),
      update: jest.fn(),
    },
    workspace_invitations: {
      findUnique: jest.fn(
        async ({ where }: { where: { token_hash: string } }) => {
          const invite = invites.find((i) => i.token_hash === where.token_hash);
          return invite
            ? { ...invite, workspace: wsOf(invite.workspace_id) }
            : null;
        },
      ),
      updateMany: jest.fn(
        async ({ where, data }: { where: Row; data: Row }) => {
          const invite = invites.find((i) => matches(i, where));
          if (!invite) return { count: 0 };
          Object.assign(invite, data);
          return { count: 1 };
        },
      ),
    },
    domains: {
      findFirst: jest.fn(
        async ({ where }: { where?: Where }) =>
          domains.find((d) => matches(d, where)) ?? null,
      ),
      count: jest.fn(
        async ({ where }: { where?: Where }) =>
          domains.filter((d) => matches(d, where)).length,
      ),
      create: jest.fn(async ({ data }: { data: Row }) => {
        const domain: Row = {
          id: nextId('dom'),
          deleted_at: null,
          verified_at: null,
          workspace_id: null,
          created_at: new Date(),
          ...data,
        };
        domains.push(domain);
        return domain;
      }),
      update: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const domain = domains.find((d) => matches(d, where));
        if (!domain) throw new Error('domain not found');
        return Object.assign(domain, data);
      }),
      updateMany: jest.fn(
        async ({ where, data }: { where: Row; data: Row }) => {
          const rows = domains.filter((d) => matches(d, where));
          rows.forEach((d) => Object.assign(d, data));
          return { count: rows.length };
        },
      ),
    },
    scans: {
      findUnique: jest.fn(
        async ({ where }: { where: Row }) =>
          scans.find((s) => matches(s, where)) ?? null,
      ),
      count: jest.fn(
        async ({ where }: { where?: Where }) =>
          scans.filter((s) => matches(s, where)).length,
      ),
      update: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
        const scan = scans.find((s) => matches(s, where));
        if (!scan) throw new Error('scan not found');
        return Object.assign(scan, data);
      }),
      updateMany: jest.fn(
        async ({ where, data }: { where: Row; data: Row }) => {
          const rows = scans.filter((s) => matches(s, where));
          rows.forEach((s) => Object.assign(s, data));
          return { count: rows.length };
        },
      ),
    },
    monitoring_domains: {
      findFirst: jest.fn(
        async ({ where }: { where?: Where }) =>
          monitors.find((m) => matches(m, where)) ?? null,
      ),
      create: jest.fn(async ({ data }: { data: Row }) => {
        const monitor: Row = { id: nextId('mon'), ...data };
        monitors.push(monitor);
        return monitor;
      }),
    },
  });

  return {
    prisma: prisma as unknown as PrismaService,
    users,
    workspaces,
    members,
    domains,
    scans,
    monitors,
    auditLogs,
    addUser(
      email: string,
      name: string | null = null,
      activeWorkspaceId: string | null = null,
    ): StoreUser {
      const user: StoreUser = {
        id: nextId('user'),
        email,
        name,
        active_workspace_id: activeWorkspaceId,
      };
      users.push(user);
      return user;
    },
    addWorkspace(
      name: string,
      type: 'PERSONAL' | 'CLIENT',
      ownerId: string,
    ): StoreWorkspace {
      const ws: StoreWorkspace = {
        id: nextId('ws'),
        name,
        workspace_type: type,
        deleted_at: null,
      };
      workspaces.push(ws);
      members.push({
        id: nextId('m'),
        workspace_id: ws.id,
        user_id: ownerId,
        role: 'OWNER',
        joined_at: new Date(500 + seq),
      });
      return ws;
    },
    addMember(workspaceId: string, userId: string, role: Role): StoreMember {
      const member: StoreMember = {
        id: nextId('m'),
        workspace_id: workspaceId,
        user_id: userId,
        role,
        joined_at: new Date(700 + seq),
      };
      members.push(member);
      return member;
    },
    addInvite(
      workspaceId: string,
      email: string,
      role: Role,
      rawToken: string,
    ): void {
      invites.push({
        id: nextId('inv'),
        workspace_id: workspaceId,
        invited_email: email,
        role,
        status: 'PENDING',
        token_hash: createHash('sha256').update(rawToken, 'utf8').digest('hex'),
        expires_at: new Date(Date.now() + 60_000),
      });
    },
    addDomain(name: string, workspaceId: string, ownerId: string): Row {
      const domain: Row = {
        id: nextId('dom'),
        name,
        workspace_id: workspaceId,
        user_id: ownerId,
        deleted_at: null,
        verified_at: new Date(),
      };
      domains.push(domain);
      return domain;
    },
    /** An anonymous (unclaimed) public scan with a known capability token. */
    addAnonymousScan(domain: string, rawToken: string): Row {
      const scan: Row = {
        id: nextId('scan'),
        user_id: null,
        domain_id: null,
        normalized_domain: domain,
        status: 'COMPLETE',
        score_total: 80,
        grade: 'B',
        completed_at: new Date(),
        access_token_hash: createHash('sha256')
          .update(rawToken, 'utf8')
          .digest('hex'),
        expires_at: new Date(Date.now() + 3_600_000),
        access_revoked_at: null,
      };
      scans.push(scan);
      return scan;
    },
  };
}

export type WorkspaceStore = ReturnType<typeof makeWorkspaceStore>;
