import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { eraseUserAccount } from './account-erasure';

type Membership = {
  role: 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
  workspace_id: string;
  workspace: { workspace_type: 'PERSONAL' | 'CLIENT' };
};

function buildTx(opts: {
  user?: { id: string; email: string; role: 'USER' | 'ADMIN' } | null;
  memberships?: Membership[];
  othersByWorkspace?: Record<string, Array<{ role: string }>>;
  ownedPersonal?: Array<{ id: string }>;
  otherAdmins?: number;
  domains?: Array<{ id: string }>;
}) {
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    users: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          opts.user === undefined
            ? { id: 'u1', email: 'owner@example.com', role: 'USER' }
            : opts.user,
        ),
      count: jest.fn().mockResolvedValue(opts.otherAdmins ?? 1),
      update: jest.fn().mockResolvedValue({}),
    },
    workspace_memberships: {
      findMany: jest
        .fn()
        .mockImplementation(
          (args: { where: { user_id: string | { not: string } } }) =>
            typeof args.where.user_id === 'string'
              ? Promise.resolve(opts.memberships ?? [])
              : Promise.resolve(
                  opts.othersByWorkspace?.[
                    (args.where as unknown as { workspace_id: string })
                      .workspace_id
                  ] ?? [],
                ),
        ),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    workspaces: {
      findMany: jest.fn().mockResolvedValue(opts.ownedPersonal ?? []),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    domains: {
      findMany: jest.fn().mockResolvedValue(opts.domains ?? []),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    monitoring_domains: { updateMany: jest.fn().mockResolvedValue({}) },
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
    workspace_invitations: { updateMany: jest.fn().mockResolvedValue({}) },
    notification_preferences: { deleteMany: jest.fn().mockResolvedValue({}) },
    magic_link_tokens: { deleteMany: jest.fn().mockResolvedValue({}) },
    notification_logs: { updateMany: jest.fn().mockResolvedValue({}) },
    test_emails: { updateMany: jest.fn().mockResolvedValue({}) },
    email_headers: { updateMany: jest.fn().mockResolvedValue({}) },
    sessions: { updateMany: jest.fn().mockResolvedValue({}) },
    audit_logs: { create: jest.fn().mockResolvedValue({}) },
  };
  return tx;
}

const run = (tx: ReturnType<typeof buildTx>) =>
  eraseUserAccount(tx as unknown as Prisma.TransactionClient, 'u1');

describe('eraseUserAccount', () => {
  it('anonymises PII, drops secrets and revokes sessions in one go', async () => {
    const tx = buildTx({
      memberships: [
        {
          role: 'OWNER',
          workspace_id: 'ws-personal',
          workspace: { workspace_type: 'PERSONAL' },
        },
      ],
      ownedPersonal: [{ id: 'ws-personal' }],
      domains: [{ id: 'dom-1' }],
    });

    const result = await run(tx);

    expect(result.erased).toBe(true);
    expect(tx.users.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: expect.objectContaining({
        email: 'deleted+u1@deleted.invalid',
        name: null,
        company_name: null,
        google_sub: null,
        linnworks_account_ref: null,
        is_linnworks_client: false,
        marketing_opt_in: false,
        active_workspace_id: null,
      }) as Record<string, unknown>,
    });
    expect(tx.notification_preferences.deleteMany).toHaveBeenCalledWith({
      where: { user_id: 'u1' },
    });
    expect(tx.magic_link_tokens.deleteMany).toHaveBeenCalledWith({
      where: { OR: [{ user_id: 'u1' }, { email: 'owner@example.com' }] },
    });
    expect(tx.email_headers.updateMany).toHaveBeenCalledWith({
      where: { test_emails: { user_id: 'u1' } },
      data: expect.objectContaining({
        raw: null,
        sending_ip: null,
        return_path: null,
      }) as Record<string, unknown>,
    });
    expect(tx.sessions.updateMany).toHaveBeenCalled();
    expect(tx.notification_logs.updateMany).toHaveBeenCalledWith({
      where: { user_id: 'u1' },
      data: expect.objectContaining({
        email: 'deleted+u1@deleted.invalid',
      }) as Record<string, unknown>,
    });
    expect(tx.test_emails.updateMany).toHaveBeenCalledWith({
      where: { user_id: 'u1' },
      data: { from_address: null, subject: null },
    });
    expect(tx.domains.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['dom-1'] } } }),
    );
    expect(tx.monitoring_domains.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { domain_id: { in: ['dom-1'] } },
        data: expect.objectContaining({
          active: false,
          suspended_reason: 'ACCOUNT_DELETED',
        }) as Record<string, unknown>,
      }),
    );
    expect(tx.workspaces.updateMany).toHaveBeenCalled();
    expect(tx.audit_logs.create).toHaveBeenCalledTimes(1);
  });

  it('is an idempotent no-op for an already-deleted account', async () => {
    const tx = buildTx({ user: null });

    const result = await run(tx);

    expect(result.erased).toBe(false);
    expect(tx.users.update).not.toHaveBeenCalled();
    expect(tx.audit_logs.create).not.toHaveBeenCalled();
  });

  it('blocks deletion for the sole owner of a client workspace that still has members', async () => {
    const tx = buildTx({
      memberships: [
        {
          role: 'OWNER',
          workspace_id: 'ws-client',
          workspace: { workspace_type: 'CLIENT' },
        },
      ],
      othersByWorkspace: { 'ws-client': [{ role: 'MEMBER' }] },
    });

    await expect(run(tx)).rejects.toThrow(ConflictException);
    expect(tx.users.update).not.toHaveBeenCalled();
    expect(tx.domains.updateMany).not.toHaveBeenCalled();
  });

  it('lets an owner leave when another owner remains, keeping the shared workspace and its domains', async () => {
    const tx = buildTx({
      memberships: [
        {
          role: 'OWNER',
          workspace_id: 'ws-client',
          workspace: { workspace_type: 'CLIENT' },
        },
      ],
      othersByWorkspace: { 'ws-client': [{ role: 'OWNER' }] },
    });

    await run(tx);

    expect(tx.workspaces.updateMany).not.toHaveBeenCalled();
    expect(tx.domains.updateMany).not.toHaveBeenCalled();
    expect(tx.workspace_memberships.deleteMany).toHaveBeenCalled();
  });

  it('deletes a client workspace the user is the only member of', async () => {
    const tx = buildTx({
      memberships: [
        {
          role: 'OWNER',
          workspace_id: 'ws-solo',
          workspace: { workspace_type: 'CLIENT' },
        },
      ],
      domains: [{ id: 'dom-9' }],
    });

    await run(tx);

    expect(tx.workspaces.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['ws-solo'] } } }),
    );
    expect(tx.domains.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspace_id: { in: ['ws-solo'] },
        }) as Record<string, unknown>,
      }),
    );
    // DB-02: everything that serves/acts for the deleted workspace is disabled.
    expect(tx.hosted_dns_records.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspace_id: 'ws-solo', disabled_at: null },
      }),
    );
    expect(tx.report_share_links.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspace_id: 'ws-solo', revoked_at: null },
      }),
    );
    expect(tx.cloudflare_connections.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspace_id: 'ws-solo', status: 'ACTIVE' },
      }),
    );
  });

  it('soft-deletes every domain in a deleted workspace, not only the ones the user added (DB-05)', async () => {
    const tx = buildTx({
      memberships: [
        {
          role: 'OWNER',
          workspace_id: 'ws-solo',
          workspace: { workspace_type: 'CLIENT' },
        },
      ],
      domains: [{ id: 'mine' }, { id: 'added-by-former-member' }],
    });
    await run(tx);
    const where = (
      tx.domains.findMany.mock.calls[0][0] as { where: Record<string, unknown> }
    ).where;
    expect(where).not.toHaveProperty('user_id');
    expect(where).toMatchObject({
      deleted_at: null,
      workspace_id: { in: ['ws-solo'] },
    });
    expect(tx.domains.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['mine', 'added-by-former-member'] } },
      }),
    );
  });

  it('leaves a workspace that still has other members, and its domains, untouched', async () => {
    const tx = buildTx({
      memberships: [
        {
          role: 'MEMBER',
          workspace_id: 'ws-team',
          workspace: { workspace_type: 'CLIENT' },
        },
      ],
      othersByWorkspace: { 'ws-team': [{ role: 'OWNER' }] },
      domains: [],
    });
    await run(tx);
    expect(tx.workspaces.updateMany).not.toHaveBeenCalled();
    expect(tx.domains.updateMany).not.toHaveBeenCalled();
    expect(tx.cloudflare_connections.updateMany).not.toHaveBeenCalled();
  });

  it('never touches financial records or the Stripe customer reference', async () => {
    const tx = buildTx({});
    await run(tx);
    const data = (
      tx.users.update.mock.calls[0][0] as { data: Record<string, unknown> }
    ).data;
    expect(data).not.toHaveProperty('stripe_customer_id');
  });

  it('refuses to delete the last platform admin, under the admin-role lock', async () => {
    const tx = buildTx({
      user: { id: 'u1', email: 'admin@example.com', role: 'ADMIN' },
      otherAdmins: 0,
    });

    await expect(run(tx)).rejects.toThrow(/last platform admin/);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.users.update).not.toHaveBeenCalled();
  });

  it('allows an admin to delete their account when another admin exists', async () => {
    const tx = buildTx({
      user: { id: 'u1', email: 'admin@example.com', role: 'ADMIN' },
      otherAdmins: 1,
    });

    await expect(run(tx)).resolves.toMatchObject({ erased: true });
  });
});
