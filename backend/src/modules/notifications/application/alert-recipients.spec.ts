import { Queue } from 'bullmq';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { NotificationsService } from './notifications.service';

function build(opts: { existingEmailLog?: boolean } = {}) {
  const alert = {
    id: 'al-1',
    user_id: 'owner',
    domain_id: 'dom-1',
    status: 'PENDING',
    severity: 'HIGH',
    type: 'DNS_RECORD_CHANGED',
    title: 't',
    body: 'b',
    recommended_action: null,
  };
  const prisma = {
    alerts: {
      findUnique: jest.fn().mockResolvedValue(alert),
      updateMany: jest.fn().mockResolvedValue({ count: 4 }),
    },
    domains: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ user_id: 'owner', workspace_id: 'ws-1' }),
    },
    workspace_memberships: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ user_id: 'owner' }, { user_id: 'admin' }]),
    },
    users: {
      findUnique: jest
        .fn()
        .mockImplementation(({ where }: { where: { id: string } }) =>
          Promise.resolve({
            id: where.id,
            email: `${where.id}@example.com`,
            deleted_at: null,
            notification_preferences: null,
          }),
        ),
    },
    notification_logs: {
      findFirst: jest
        .fn()
        .mockResolvedValue(opts.existingEmailLog ? { id: 'x' } : null),
      create: jest
        .fn()
        .mockImplementation(({ data }: { data: { user_id: string } }) =>
          Promise.resolve({ id: `log-${data.user_id}`, subject: 's' }),
        ),
    },
  };
  const queue = { add: jest.fn().mockResolvedValue({}), getJob: jest.fn() };
  const entitlements = {
    getWorkspaceIdForDomain: jest.fn().mockResolvedValue('ws-1'),
    canSendAutomatedAlerts: jest
      .fn()
      .mockResolvedValue({ allowed: true, reason: 'ACTIVE' }),
  };
  const service = new NotificationsService(
    prisma as unknown as PrismaService,
    queue as unknown as Queue,
    undefined,
    undefined,
    entitlements as never,
  );
  return { service, prisma, queue };
}

describe('alert email recipients', () => {
  it('notifies the alert owner and workspace admins exactly once each', async () => {
    const { service, queue } = build();
    const queued = await service.dispatchAlertNotifications('al-1');
    expect(queued).toBe(2);
    const users = queue.add.mock.calls.map(
      (c: unknown[]) => (c[1] as { userId: string }).userId,
    );
    expect(users.sort()).toEqual(['admin', 'owner']);
  });

  it('checks for an existing log on the EMAIL channel only (logs for other channels must not suppress email)', async () => {
    const { service, prisma } = build();
    await service.dispatchAlertNotifications('al-1');
    expect(prisma.notification_logs.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({ channel: 'EMAIL' }) as unknown,
    });
  });

  it('does not send again when the email was already logged (retry-safe)', async () => {
    const { service, queue } = build({ existingEmailLog: true });
    expect(await service.dispatchAlertNotifications('al-1')).toBe(0);
    expect(queue.add).not.toHaveBeenCalled();
  });
});

describe('markAllRead', () => {
  it('acknowledges only OPEN alerts in the caller scope', async () => {
    const { service, prisma } = build();
    const result = await service.markAllRead('owner');
    expect(result.updated).toBe(4);
    expect(prisma.alerts.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        user_id: 'owner',
        lifecycle_status: 'OPEN',
      }) as unknown,
      data: expect.objectContaining({
        lifecycle_status: 'ACKNOWLEDGED',
      }) as unknown,
    });
  });
});

describe('sendTestAlert EMAIL channel', () => {
  function buildEmail(status: 'SENT' | 'NOT_CONFIGURED' | 'DEV_NOOP') {
    const update = jest.fn().mockResolvedValue({});
    const prisma = {
      users: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'u1',
          email: 'me@example.com',
          deleted_at: null,
        }),
      },
      notification_logs: {
        create: jest.fn().mockResolvedValue({ id: 'log-1' }),
        update,
      },
    };
    const sendEmail = jest.fn().mockResolvedValue({
      accepted: status === 'SENT',
      status,
      providerMessageId: 'mid-1',
    });
    const service = new NotificationsService(
      prisma as unknown as PrismaService,
      {} as unknown as Queue,
      undefined,
      { sendEmail },
    );
    return { service, sendEmail, update };
  }

  it('sends only to the signed-in user and records SENT with the provider id', async () => {
    const { service, sendEmail, update } = buildEmail('SENT');
    await expect(service.sendTestAlert('u1')).resolves.toEqual({
      sent: true,
      channel: 'EMAIL',
    });
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'me@example.com' }),
    );
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'SENT',
          provider_message_id: 'mid-1',
        }) as unknown,
      }),
    );
  });

  it.each(['NOT_CONFIGURED', 'DEV_NOOP'] as const)(
    'never reports success when the provider is %s',
    async (status) => {
      const { service, update } = buildEmail(status);
      await expect(service.sendTestAlert('u1')).rejects.toThrow(
        'Test email failed',
      );
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'FAILED' }) as unknown,
        }),
      );
    },
  );
});

describe('alert recipients: membership, scope and skipped-alert outcomes', () => {
  it('never emails a removed member, including the alert owner', async () => {
    const { service, prisma, queue } = build();
    // only "admin" is still a member of the workspace
    prisma.workspace_memberships.findMany
      .mockReset()
      .mockResolvedValueOnce([{ user_id: 'admin' }])
      .mockResolvedValueOnce([{ user_id: 'admin' }]);
    const queued = await service.dispatchAlertNotifications('al-1');
    expect(queued).toBe(1);
    const users = queue.add.mock.calls.map(
      (c: unknown[]) => (c[1] as { userId: string }).userId,
    );
    expect(users).toEqual(['admin']);
  });

  it('per-admin alerts (recipientScope USER) go to their own user only', async () => {
    const { service, prisma, queue } = build();
    prisma.alerts.findUnique.mockResolvedValue({
      id: 'al-2',
      user_id: 'admin',
      domain_id: 'dom-1',
      status: 'PENDING',
      severity: 'HIGH',
      type: 'DNS_FIX_PROPOSED',
      title: 't',
      body: 'b',
      recommended_action: null,
      payload: { recipientScope: 'USER' },
    });
    expect(await service.dispatchAlertNotifications('al-2')).toBe(1);
    const users = queue.add.mock.calls.map(
      (c: unknown[]) => (c[1] as { userId: string }).userId,
    );
    expect(users).toEqual(['admin']);
  });

  it('records SUPPRESSED when every recipient is opted out, so it is never an orphan', async () => {
    const { service, prisma } = build();
    prisma.users.findUnique.mockResolvedValue({
      id: 'x',
      email: 'x@example.com',
      deleted_at: null,
      notification_preferences: { email_enabled: false },
    });
    expect(await service.dispatchAlertNotifications('al-1')).toBe(0);
    expect(prisma.alerts.updateMany).toHaveBeenCalledWith({
      where: { id: 'al-1', status: 'PENDING' },
      data: { status: 'SUPPRESSED' },
    });
  });

  it('a SUPPRESSED (skipped) alert is never delivered later, e.g. after an upgrade', async () => {
    const { service, prisma, queue } = build();
    prisma.alerts.findUnique.mockResolvedValue({
      id: 'al-1',
      user_id: 'owner',
      domain_id: 'dom-1',
      status: 'SUPPRESSED',
      type: 'SPOOFING_ATTEMPT',
    });
    expect(await service.dispatchAlertNotifications('al-1')).toBe(0);
    expect(queue.add).not.toHaveBeenCalled();
  });
});
