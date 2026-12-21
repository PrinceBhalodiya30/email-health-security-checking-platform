import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { DisposableEmailService } from '../../auth/application/disposable-email.service';
import { EmailNormalisationService } from '../../auth/application/email-normalisation.service';
import { WorkspaceAccessService } from './workspace-access.service';
import { WorkspacesService } from './workspaces.service';

/** Jest asymmetric matchers are typed `any`; keep them `unknown` when nested. */
const asMatcher = (matcher: unknown): unknown => matcher;

function makeAccess(prisma: PrismaService) {
  return new WorkspaceAccessService(prisma);
}

describe('Workspace P1 authorization', () => {
  it('allows OWNER, ADMIN and MEMBER to operate, while VIEWER remains read-only', () => {
    const prisma = {} as unknown as PrismaService;
    const access = makeAccess(prisma);
    for (const role of ['OWNER', 'ADMIN', 'MEMBER'] as const) {
      expect(() => access.assertCanOperate({ role })).not.toThrow();
    }
    expect(() => access.assertCanOperate({ role: 'VIEWER' })).toThrow(
      ForbiddenException,
    );
  });
  it('rejects workspace actions for a VIEWER', async () => {
    const prisma = {
      workspace_memberships: {
        findFirst: jest.fn().mockResolvedValue({
          role: 'VIEWER',
          workspace_id: 'ws-1',
          workspace: { id: 'ws-1', deleted_at: null },
        }),
      },
    } as unknown as PrismaService;
    const access = makeAccess(prisma);
    const membership = await access.assertMembership('user-1', 'ws-1');
    expect(() => access.assertRoles(membership, ['OWNER', 'ADMIN'])).toThrow(
      ForbiddenException,
    );
  });

  it('protects the workspace OWNER from removal', async () => {
    const actorMembership = {
      role: 'ADMIN',
      workspace_id: 'ws-1',
      workspace: { id: 'ws-1', deleted_at: null },
    };
    const targetMembership = { id: 'member-owner', role: 'OWNER' };
    const prisma = {
      workspace_memberships: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(actorMembership)
          .mockResolvedValueOnce(targetMembership),
      },
    } as unknown as PrismaService;
    const access = makeAccess(prisma);
    const queue = { add: jest.fn() };
    const config = {
      get: jest.fn((_key: string, fallback: unknown) => fallback),
    };
    const service = new WorkspacesService(
      prisma,
      access,
      config as never,
      queue as never,
    );

    await expect(
      service.removeMember('admin-1', 'ws-1', 'owner-1'),
    ).rejects.toThrow(ConflictException);
  });

  it('refuses an invitation accepted by a different email', async () => {
    const now = new Date();
    const invitation = {
      id: 'invite-1',
      workspace_id: 'ws-1',
      invited_email: 'invited@example.com',
      role: 'MEMBER',
      status: 'PENDING',
      expires_at: new Date(now.getTime() + 60_000),
      workspace: { id: 'ws-1', name: 'Client One' },
    };
    const tx = {
      workspace_invitations: {
        findUnique: jest.fn().mockResolvedValue(invitation),
        update: jest.fn(),
      },
      users: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'user-1',
          email: 'different@example.com',
        }),
      },
    };
    const prisma = {
      $transaction: jest.fn(
        (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
      ),
    } as unknown as PrismaService;
    const access = makeAccess(prisma);
    const queue = { add: jest.fn() };
    const config = {
      get: jest.fn((_key: string, fallback: unknown) => fallback),
    };
    const service = new WorkspacesService(
      prisma,
      access,
      config as never,
      queue as never,
    );

    await expect(
      service.acceptInvitation('user-1', 'secure-token'),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects an unknown workspace by returning 404', async () => {
    const prisma = {
      workspace_memberships: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    } as unknown as PrismaService;
    const access = makeAccess(prisma);
    await expect(access.assertMembership('user-1', 'missing')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('counts urgent fixes from each domain latest scan only', async () => {
    const access = {
      assertMembership: jest.fn().mockResolvedValue({ role: 'OWNER' }),
    } as unknown as WorkspaceAccessService;
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'dom-1',
        name: 'seller.example',
        current_score: 82,
        current_grade: 'B',
        verified_at: new Date(),
        scans_scans_domain_idTodomains: [
          { findings: [{ id: 'current-urgent' }] },
        ],
      },
    ]);
    const prisma = {
      domains: { findMany },
      alerts: { count: jest.fn().mockResolvedValue(2) },
    } as unknown as PrismaService;
    const service = new WorkspacesService(
      prisma,
      access,
      { get: jest.fn() } as never,
      { add: jest.fn() } as never,
    );

    await expect(service.getOverview('user-1', 'ws-1')).resolves.toEqual(
      expect.objectContaining({ urgentFixes: 1, unreadAlerts: 2 }),
    );
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: asMatcher(
          expect.objectContaining({
            scans_scans_domain_idTodomains: asMatcher(
              expect.objectContaining({
                take: 1,
                select: asMatcher(
                  expect.objectContaining({
                    findings: asMatcher(
                      expect.objectContaining({
                        where: { severity: { in: ['HIGH', 'CRITICAL'] } },
                      }),
                    ),
                  }),
                ),
              }),
            ),
          }),
        ),
      }),
    );
  });

  it('refuses a second use of an already-accepted invitation link', async () => {
    const now = new Date();
    const invitation = {
      id: 'invite-1',
      workspace_id: 'ws-1',
      invited_email: 'invited@example.com',
      role: 'VIEWER',
      status: 'ACCEPTED',
      expires_at: new Date(now.getTime() + 60_000),
      workspace: { id: 'ws-1', name: 'Client One' },
    };
    const tx = {
      workspace_invitations: {
        findUnique: jest.fn().mockResolvedValue(invitation),
        updateMany: jest.fn(),
      },
      users: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'user-1',
          email: 'invited@example.com',
        }),
        update: jest.fn(),
      },
      workspace_memberships: { create: jest.fn(), update: jest.fn() },
    };
    const prisma = {
      $transaction: jest.fn(
        (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
      ),
    } as unknown as PrismaService;
    const service = new WorkspacesService(
      prisma,
      makeAccess(prisma),
      { get: jest.fn((_k: string, f: unknown) => f) } as never,
      { add: jest.fn() } as never,
    );

    await expect(
      service.acceptInvitation('user-1', 'secure-token'),
    ).rejects.toThrow('already been used');
    expect(tx.workspace_invitations.updateMany).not.toHaveBeenCalled();
    expect(tx.workspace_memberships.create).not.toHaveBeenCalled();
    expect(tx.users.update).not.toHaveBeenCalled();
  });

  it('refuses a concurrent second accept that loses the PENDING -> ACCEPTED race', async () => {
    const now = new Date();
    const tx = {
      workspace_invitations: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'invite-1',
          workspace_id: 'ws-1',
          invited_email: 'invited@example.com',
          role: 'MEMBER',
          status: 'PENDING',
          expires_at: new Date(now.getTime() + 60_000),
          workspace: { id: 'ws-1', name: 'Client One' },
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      users: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'user-1',
          email: 'invited@example.com',
        }),
      },
      workspace_memberships: { create: jest.fn() },
    };
    const prisma = {
      $transaction: jest.fn((cb: (c: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaService;
    const service = new WorkspacesService(
      prisma,
      makeAccess(prisma),
      { get: jest.fn((_k: string, f: unknown) => f) } as never,
      { add: jest.fn() } as never,
    );

    await expect(
      service.acceptInvitation('user-1', 'secure-token'),
    ).rejects.toThrow(ConflictException);
    expect(tx.workspace_memberships.create).not.toHaveBeenCalled();
  });

  describe('deleteWorkspace', () => {
    function build(opts: { role?: string; type?: 'CLIENT' | 'PERSONAL' }) {
      const tx = {
        workspaces: { update: jest.fn().mockResolvedValue({}) },
        users: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        monitoring_domains: {
          updateMany: jest.fn().mockResolvedValue({ count: 2 }),
        },
        domains: { updateMany: jest.fn().mockResolvedValue({ count: 3 }) },
        hosted_dns_records: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
        report_share_links: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
        dns_fix_proposals: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
        dmarc_reporting_addresses: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
        cloudflare_connections: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
        audit_logs: { create: jest.fn().mockResolvedValue({}) },
      };
      const prisma = {
        workspaces: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'ws-1',
            workspace_type: opts.type ?? 'CLIENT',
          }),
        },
        $transaction: jest.fn((cb: (c: typeof tx) => Promise<unknown>) =>
          cb(tx),
        ),
      } as unknown as PrismaService;
      const access = {
        assertMembership: jest
          .fn()
          .mockResolvedValue({ role: opts.role ?? 'OWNER' }),
        assertRoles: jest.fn((m: { role: string }, allowed: string[]) => {
          if (!allowed.includes(m.role)) throw new ForbiddenException('role');
        }),
      } as unknown as WorkspaceAccessService;
      const service = new WorkspacesService(
        prisma,
        access,
        { get: jest.fn() } as never,
        { add: jest.fn() } as never,
      );
      return { service, tx };
    }

    it('soft-deletes the workspace, pauses its monitors and removes its domains atomically', async () => {
      const { service, tx } = build({});
      await expect(service.deleteWorkspace('user-1', 'ws-1')).resolves.toEqual({
        deleted: true,
        workspaceId: 'ws-1',
      });
      expect(tx.workspaces.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'ws-1' },
          data: asMatcher(
            expect.objectContaining({
              deleted_at: asMatcher(expect.any(Date)),
            }),
          ),
        }),
      );
      expect(tx.users.updateMany).toHaveBeenCalledWith({
        where: { active_workspace_id: 'ws-1' },
        data: { active_workspace_id: null },
      });
      // DB-02: hosted DNS, share links, fix proposals, reporting addresses and
      // Cloudflare tokens of the deleted workspace are disabled in the same tx.
      expect(tx.hosted_dns_records.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { workspace_id: 'ws-1', disabled_at: null },
        }),
      );
      expect(tx.dns_fix_proposals.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            workspace_id: 'ws-1',
            status: { in: ['REQUESTED', 'PROPOSED'] },
          },
        }),
      );
      expect(tx.cloudflare_connections.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { workspace_id: 'ws-1', status: 'ACTIVE' },
        }),
      );
      expect(tx.monitoring_domains.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: asMatcher(
            expect.objectContaining({ active: false, status: 'PAUSED' }),
          ),
        }),
      );
      expect(tx.domains.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { workspace_id: 'ws-1', deleted_at: null },
        }),
      );
      expect(tx.audit_logs.create).toHaveBeenCalledWith({
        data: asMatcher(
          expect.objectContaining({
            action: 'workspace.deleted',
            after: { domainsRemoved: 3 },
          }),
        ),
      });
    });

    it.each(['ADMIN', 'MEMBER', 'VIEWER'])(
      'refuses %s (OWNER only) without touching anything',
      async (role) => {
        const { service, tx } = build({ role });
        await expect(service.deleteWorkspace('user-1', 'ws-1')).rejects.toThrow(
          ForbiddenException,
        );
        expect(tx.workspaces.update).not.toHaveBeenCalled();
        expect(tx.domains.updateMany).not.toHaveBeenCalled();
      },
    );

    it('never deletes the personal workspace', async () => {
      const { service, tx } = build({ type: 'PERSONAL' });
      await expect(service.deleteWorkspace('user-1', 'ws-1')).rejects.toThrow(
        ConflictException,
      );
      expect(tx.workspaces.update).not.toHaveBeenCalled();
    });
  });

  describe('createInvitation', () => {
    function build(opts: { member?: boolean; pending?: boolean }) {
      const create = jest
        .fn()
        .mockImplementation(({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({
            id: 'inv-1',
            invited_email: data.invited_email,
            role: data.role,
            status: 'PENDING',
            expires_at: data.expires_at,
            created_at: new Date(),
          }),
        );
      const updateMany = jest.fn().mockResolvedValue({ count: 0 });
      const add = jest.fn().mockResolvedValue({});
      const prisma = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
          fn(prisma),
        ),
        workspace_memberships: {
          findFirst: jest
            .fn()
            .mockResolvedValue(opts.member ? { id: 'm-x' } : null),
        },
        workspace_invitations: {
          updateMany,
          findFirst: jest
            .fn()
            .mockResolvedValue(opts.pending ? { id: 'inv-old' } : null),
          create,
        },
      } as unknown as PrismaService;
      const access = {
        assertMembership: jest.fn().mockResolvedValue({ role: 'OWNER' }),
        assertRoles: jest.fn(),
      } as unknown as WorkspaceAccessService;
      const service = new WorkspacesService(
        prisma,
        access,
        { get: jest.fn((_k: string, f: unknown) => f) } as never,
        { add } as never,
      );
      return { service, create, updateMany, add };
    }

    it('creates a single-use invitation that expires in 7 days and stores only a token hash', async () => {
      const { service, create, add } = build({});
      const before = Date.now();

      const res = await service.createInvitation(
        'user-1',
        'ws-1',
        ' New@Example.com ',
        'VIEWER',
      );

      const data = (
        create.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;
      expect(data.invited_email).toBe('new@example.com');
      expect(data.token_hash).toMatch(/^[0-9a-f]{64}$/);
      const ttl = (data.expires_at as Date).getTime() - before;
      expect(ttl).toBeGreaterThan(7 * 86_400_000 - 5_000);
      expect(ttl).toBeLessThan(7 * 86_400_000 + 5_000);
      const payload = (add.mock.calls[0] as unknown[])[1] as {
        inviteUrl: string;
      };
      const rawToken = new URL(payload.inviteUrl).searchParams.get('token');
      expect(rawToken).toBeTruthy();
      expect(JSON.stringify(res)).not.toContain(rawToken as string);
      expect(data.token_hash).not.toBe(rawToken);
    });

    it('refuses to invite someone who is already a member', async () => {
      const { service, create } = build({ member: true });
      await expect(
        service.createInvitation('user-1', 'ws-1', 'a@b.com', 'MEMBER'),
      ).rejects.toThrow('already a member');
      expect(create).not.toHaveBeenCalled();
    });

    it('expires stale pending invitations first so they do not block a re-invite', async () => {
      const { service, updateMany, create } = build({});
      await service.createInvitation('user-1', 'ws-1', 'a@b.com', 'MEMBER');
      expect(updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: asMatcher(
            expect.objectContaining({
              status: 'PENDING',
              expires_at: asMatcher(
                expect.objectContaining({ lte: asMatcher(expect.any(Date)) }),
              ),
            }),
          ),
          data: asMatcher(expect.objectContaining({ status: 'EXPIRED' })),
        }),
      );
      expect(create).toHaveBeenCalled();
    });

    it('still refuses a duplicate live pending invitation', async () => {
      const { service } = build({ pending: true });
      await expect(
        service.createInvitation('user-1', 'ws-1', 'a@b.com', 'MEMBER'),
      ).rejects.toThrow('active invitation already exists');
    });
  });

  it('rejects an expired invitation and marks it EXPIRED', async () => {
    const now = new Date();
    const invitation = {
      id: 'invite-exp',
      workspace_id: 'ws-1',
      invited_email: 'invited@example.com',
      role: 'MEMBER',
      status: 'PENDING',
      expires_at: new Date(now.getTime() - 60_000),
      workspace: { id: 'ws-1', name: 'Client One' },
    };
    const updateMock = jest.fn().mockResolvedValue({});
    const tx = {
      workspace_invitations: {
        findUnique: jest.fn().mockResolvedValue(invitation),
        update: updateMock,
      },
      users: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'user-1',
          email: 'invited@example.com',
        }),
      },
    };
    let transactionCommitted = false;
    const prisma = {
      $transaction: jest.fn(
        async (callback: (client: typeof tx) => Promise<unknown>) => {
          const result = await callback(tx);
          transactionCommitted = true;
          return result;
        },
      ),
    } as unknown as PrismaService;
    const service = new WorkspacesService(
      prisma,
      makeAccess(prisma),
      { get: jest.fn((_k: string, f: unknown) => f) } as never,
      { add: jest.fn() } as never,
    );

    await expect(
      service.acceptInvitation('user-1', 'expired-token'),
    ).rejects.toThrow('This invitation has expired.');
    expect(transactionCommitted).toBe(true);
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'invite-exp' },
        data: asMatcher(expect.objectContaining({ status: 'EXPIRED' })),
      }),
    );
  });
  it('never lowers an existing member role when accepting a lower-role invitation', async () => {
    const now = new Date();
    const memberUpdate = jest.fn();
    const tx = {
      workspace_invitations: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'invite-1',
          workspace_id: 'ws-1',
          invited_email: 'owner@example.com',
          role: 'VIEWER',
          status: 'PENDING',
          expires_at: new Date(now.getTime() + 60_000),
          workspace: { id: 'ws-1', name: 'Client One' },
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      users: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'user-1', email: 'owner@example.com' }),
        update: jest.fn(),
      },
      workspace_memberships: {
        findUnique: jest.fn().mockResolvedValue({ id: 'm-1', role: 'OWNER' }),
        // The accepting user already owns a PERSONAL workspace.
        findFirst: jest.fn().mockResolvedValue({ workspace_id: 'personal-1' }),
        create: jest.fn(),
        update: memberUpdate,
      },
    };
    const prisma = {
      $transaction: jest.fn((cb: (c: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaService;
    const service = new WorkspacesService(
      prisma,
      makeAccess(prisma),
      { get: jest.fn((_k: string, f: unknown) => f) } as never,
      { add: jest.fn() } as never,
    );
    await service.acceptInvitation('user-1', 'secure-token');
    expect(memberUpdate).not.toHaveBeenCalled();
    expect(tx.workspace_memberships.create).not.toHaveBeenCalled();
  });

  it('rejects invalid email addresses in createInvitation', async () => {
    const prisma = {
      workspace_memberships: {
        findFirst: jest.fn().mockResolvedValue({
          role: 'OWNER',
          workspace_id: 'ws-1',
          workspace: { id: 'ws-1', deleted_at: null },
        }),
      },
    } as unknown as PrismaService;
    const config = { get: jest.fn((_k: string, f: unknown) => f) };
    const service = new WorkspacesService(
      prisma,
      makeAccess(prisma),
      config as never,
      { add: jest.fn() } as never,
      new EmailNormalisationService(),
      new DisposableEmailService(config as never, undefined, [
        'mailinator.com',
      ]),
    );

    await expect(
      service.createInvitation('user-1', 'ws-1', 'not-an-email', 'MEMBER'),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects disposable/temporary email addresses in createInvitation', async () => {
    const prisma = {
      workspace_memberships: {
        findFirst: jest.fn().mockResolvedValue({
          role: 'OWNER',
          workspace_id: 'ws-1',
          workspace: { id: 'ws-1', deleted_at: null },
        }),
      },
    } as unknown as PrismaService;
    const config = { get: jest.fn((_k: string, f: unknown) => f) };
    const service = new WorkspacesService(
      prisma,
      makeAccess(prisma),
      config as never,
      { add: jest.fn() } as never,
      new EmailNormalisationService(),
      new DisposableEmailService(config as never, undefined, [
        'mailinator.com',
      ]),
    );

    await expect(
      service.createInvitation(
        'user-1',
        'ws-1',
        'temp@mailinator.com',
        'MEMBER',
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
