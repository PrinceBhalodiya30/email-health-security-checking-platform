import { NotFoundException } from '@nestjs/common';
import { Job, Queue, UnrecoverableError } from 'bullmq';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { EmailProvider } from '../../../infrastructure/email/email-provider.interface';

type SendEmailMock = jest.Mock<
  ReturnType<EmailProvider['sendEmail']>,
  Parameters<EmailProvider['sendEmail']>
>;
import { NOTIFICATION_JOBS } from '../../../infrastructure/queue/queue.constants';
import {
  SendAlertEmailPayload,
  SendAlertWebhookPayload,
  SendWeeklySummaryPayload,
} from '../../../infrastructure/queue/queue.types';
import { WeeklySummaryService } from './weekly-summary.service';
import { NotificationsProcessor } from '../../../worker/processors/notifications.processor';
import { NotificationsService } from './notifications.service';
import { WebhookChannelService } from './webhook-channel.service';

/** Jest asymmetric matchers are typed `any`; keep them `unknown` when nested. */
const asMatcher = (matcher: unknown): unknown => matcher;

describe('Phase 10 Notifications & Delivery Reliability', () => {
  it('filters domain alerts without exposing alerts for another domain', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const count = jest.fn().mockResolvedValue(0);
    const prisma = {
      alerts: { findMany, count },
    } as unknown as PrismaService;
    const queue = {
      add: jest.fn(),
    } as unknown as Queue<SendAlertEmailPayload>;
    const service = new NotificationsService(prisma, queue);

    await service.listAlerts('user-1', {
      domainId: 'dom-1',
      page: 1,
      limit: 20,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: asMatcher(
          expect.objectContaining({
            user_id: 'user-1',
            domain_id: 'dom-1',
          }),
        ),
      }),
    );
  });

  it('getUnreadCount counts only OPEN alerts in the caller scope with one COUNT', async () => {
    const count = jest.fn().mockResolvedValue(7);
    const findMany = jest.fn();
    const prisma = {
      alerts: { findMany, count },
    } as unknown as PrismaService;
    const queue = {
      add: jest.fn(),
    } as unknown as Queue<SendAlertEmailPayload>;
    const service = new NotificationsService(prisma, queue);

    await expect(service.getUnreadCount('user-1')).resolves.toEqual({
      unreadCount: 7,
    });
    expect(count).toHaveBeenCalledTimes(1);
    expect(findMany).not.toHaveBeenCalled();
    expect(count).toHaveBeenCalledWith({
      where: asMatcher({ user_id: 'user-1', lifecycle_status: 'OPEN' }),
    });
  });

  function scopedService(workspaceType: 'PERSONAL' | 'CLIENT') {
    const count = jest.fn().mockResolvedValue(2);
    const logsFindMany = jest.fn().mockResolvedValue([]);
    const logsCount = jest.fn().mockResolvedValue(0);
    const prisma = {
      alerts: { count },
      notification_logs: { findMany: logsFindMany, count: logsCount },
    } as unknown as PrismaService;
    const workspaceAccess = {
      getActiveWorkspaceId: jest.fn().mockResolvedValue('ws-1'),
      assertMembership: jest
        .fn()
        .mockResolvedValue({ workspace: { workspace_type: workspaceType } }),
      assertCanOperate: jest.fn(),
    };
    const service = new NotificationsService(
      prisma,
      { add: jest.fn() } as unknown as Queue<SendAlertEmailPayload>,
      undefined,
      workspaceAccess as never,
    );
    return { service, count, logsFindMany, workspaceAccess };
  }

  it("getUnreadCount in the PERSONAL workspace includes the user's own domainless alerts", async () => {
    const { service, count, workspaceAccess } = scopedService('PERSONAL');

    await service.getUnreadCount('user-1');
    expect(workspaceAccess.assertMembership).toHaveBeenCalledWith(
      'user-1',
      'ws-1',
    );
    expect(count).toHaveBeenCalledWith({
      where: asMatcher({
        OR: [
          { domains: { workspace_id: 'ws-1', deleted_at: null } },
          { domain_id: null, user_id: 'user-1' },
        ],
        lifecycle_status: 'OPEN',
      }),
    });
  });

  it("a CLIENT workspace shows only that client's domain alerts", async () => {
    const { service, count } = scopedService('CLIENT');

    await service.getUnreadCount('user-1');
    expect(count).toHaveBeenCalledWith({
      where: asMatcher({
        OR: [{ domains: { workspace_id: 'ws-1', deleted_at: null } }],
        lifecycle_status: 'OPEN',
      }),
    });
  });

  it('delivery logs are scoped to the active workspace; alert-less logs are PERSONAL only', async () => {
    const client = scopedService('CLIENT');
    await client.service.listDeliveryLogs('user-1');
    expect(client.logsFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: asMatcher({
          user_id: 'user-1',
          OR: [
            {
              alerts: {
                OR: [{ domains: { workspace_id: 'ws-1', deleted_at: null } }],
              },
            },
          ],
        }),
      }),
    );

    const personal = scopedService('PERSONAL');
    await personal.service.listDeliveryLogs('user-1');
    const where = (
      personal.logsFindMany.mock.calls[0] as [{ where: { OR: unknown[] } }]
    )[0].where;
    expect(where.OR).toContainEqual({ alert_id: null });
  });

  it('enforces tenant isolation, respects preferences, and prevents duplicate notifications', async () => {
    const queue = {
      add: jest.fn().mockResolvedValue({}),
    } as unknown as Queue<SendAlertEmailPayload>;
    const createLogMock = jest.fn();
    const prisma = {
      alerts: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue({
          id: 'alert-1',
          organisation_id: 'org-1',
          type: 'DMARC_POLICY_CHANGED',
          severity: 'HIGH',
          title: 'DMARC weakened',
          body: 'DMARC changed to p=none',
          status: 'PENDING',
        }),
      },
      organisation_members: {
        findMany: jest.fn().mockResolvedValue([
          {
            user_id: 'u-opted-out',
            users: { id: 'u-opted-out', email: 'a@b.com', deleted_at: null },
            notification_preferences: {
              email_enabled: false,
              critical_alerts: true,
              warning_alerts: true,
            },
          },
          {
            user_id: 'u-already-sent',
            users: { id: 'u-already-sent', email: 'c@d.com', deleted_at: null },
            notification_preferences: {
              email_enabled: true,
              critical_alerts: true,
              warning_alerts: true,
            },
          },
        ]),
      },
      notification_logs: {
        findFirst: jest.fn().mockResolvedValue({ id: 'existing-log' }),
        create: createLogMock,
      },
    } as unknown as PrismaService;

    const service = new NotificationsService(prisma, queue);
    await expect(service.getAlert('org-other', 'alert-1')).rejects.toThrow(
      NotFoundException,
    );

    const dispatched = await service.dispatchAlertNotifications('alert-1');
    expect(dispatched).toBe(0);
    expect(createLogMock).not.toHaveBeenCalled();
  });

  function summaryProcessor(options: {
    recent: string[];
    domains?: unknown[];
    sendEmail: jest.Mock;
  }) {
    const prefsPage = [
      {
        user_id: 'user-1',
        users: { id: 'user-1', email: 'owner@example.com' },
      },
    ];
    const prisma = {
      notification_preferences: {
        findMany: jest.fn().mockResolvedValue(prefsPage),
      },
      notification_logs: {
        findMany: jest
          .fn()
          .mockResolvedValue(options.recent.map((user_id) => ({ user_id }))),
        create: jest.fn().mockResolvedValue({ id: 'summary-log-1' }),
        update: jest.fn().mockResolvedValue({}),
      },
      domains: { findMany: jest.fn().mockResolvedValue(options.domains ?? []) },
      dmarc_report_records: { groupBy: jest.fn().mockResolvedValue([]) },
      scans: { findFirst: jest.fn().mockResolvedValue(null) },
    } as unknown as PrismaService;
    const emailProvider: EmailProvider = { sendEmail: options.sendEmail };
    const processor = new NotificationsProcessor(
      prisma,
      emailProvider,
      undefined,
      undefined,
      new WeeklySummaryService(prisma, emailProvider),
    );
    return { processor, prisma };
  }
  const summaryJob = {
    name: NOTIFICATION_JOBS.SEND_WEEKLY_SUMMARY,
    data: {
      batchSize: 100,
      correlationId: 'summary-1',
      idempotencyKey: 'weekly-summary',
      requestedAt: new Date().toISOString(),
    },
  } as unknown as Job<SendWeeklySummaryPayload>;

  it('does not re-send a weekly summary inside the window (scheduler fires on Redis re-registration)', async () => {
    const sendEmail = jest.fn();
    const { processor, prisma } = summaryProcessor({
      recent: ['user-1'],
      sendEmail,
    });
    const result = await processor.process(summaryJob);
    expect(result).toEqual({ outcome: 'weekly_summary_complete', sent: 0 });
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(prisma.notification_logs.create).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('sends weekly summaries only for opted-in users and marks unavailable DMARC metrics honestly', async () => {
    const sendEmail = jest.fn().mockResolvedValue({
      accepted: true,
      status: 'SENT',
      providerMessageId: 'summary-message-1',
    });
    const { processor } = summaryProcessor({
      recent: [],
      sendEmail,
      domains: [
        {
          id: 'dom-1',
          name: 'mystore.com',
          current_score: 82,
          current_grade: 'B',
          alerts: [{ id: 'alert-1' }],
        },
      ],
    });

    const result = await processor.process(summaryJob);

    expect(result).toEqual({ outcome: 'weekly_summary_complete', sent: 1 });
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'owner@example.com',
        textBody: asMatcher(
          expect.stringContaining('mystore.com: score 82/100 (grade B)'),
        ),
      }),
    );
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        textBody: asMatcher(
          expect.stringContaining('no aggregate report data'),
        ),
      }),
    );
  });

  it('records FAILED (never fake SENT) when email provider is NOT_CONFIGURED or fails', async () => {
    const updateMock = jest.fn().mockResolvedValue({});
    const prisma = {
      notification_logs: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'log-1', status: 'QUEUED' }),
        update: updateMock,
      },
      alerts: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    } as unknown as PrismaService;

    const emailProvider: EmailProvider = {
      sendEmail: jest.fn().mockResolvedValue({
        providerMessageId: 'not-configured',
        accepted: false,
        status: 'NOT_CONFIGURED',
      }),
    };

    const processor = new NotificationsProcessor(prisma, emailProvider);
    // BE-05: a permanent delivery failure must fail the BullMQ job, not
    // return normally (which would record the job as completed).
    await expect(
      processor.process({
        name: NOTIFICATION_JOBS.SEND_ALERT_EMAIL,
        data: {
          notificationLogId: 'log-1',
          alertId: 'alert-1',
          userId: 'u1',
          email: 'u1@example.com',
          subject: 'Alert',
          textBody: 'Body',
          correlationId: 'c1',
          idempotencyKey: 'k1',
          requestedAt: new Date().toISOString(),
        },
      } as unknown as Job<SendAlertEmailPayload>),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'log-1' },
      data: { status: 'FAILED', error: 'Email provider is NOT_CONFIGURED' },
    });
  });

  it('queues webhook notifications instead of delivering them in the monitoring request', async () => {
    const add = jest.fn().mockResolvedValue({});
    const queue = { add } as unknown as Queue<
      SendAlertEmailPayload | SendAlertWebhookPayload
    >;
    const prisma = {
      alerts: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'alert-1',
          user_id: 'user-1',
          type: 'DNS_RECORD_CHANGED',
          severity: 'HIGH',
          title: 'DNS changed',
          body: 'SPF changed',
          status: 'PENDING',
        }),
      },
      users: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'user-1',
          email: 'owner@example.com',
          deleted_at: null,
        }),
      },
      notification_preferences: {
        findUnique: jest.fn().mockResolvedValue({
          slack_enabled: true,
          slack_webhook_url_encrypted: 'encrypted-url',
          teams_enabled: false,
          teams_webhook_url_encrypted: null,
        }),
      },
      notification_logs: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'log-1' }),
        update: jest.fn().mockResolvedValue({}),
      },
    } as unknown as PrismaService;
    const sendWebhook = jest.fn();
    const webhookChannels = {
      decryptWebhookUrl: jest
        .fn()
        .mockReturnValue('https://hooks.slack.com/services/example'),
      send: sendWebhook,
    } as unknown as WebhookChannelService;
    const service = new NotificationsService(prisma, queue, webhookChannels);

    await expect(service.dispatchWebhookNotifications('alert-1')).resolves.toBe(
      1,
    );
    expect(sendWebhook).not.toHaveBeenCalled();
    expect(add).toHaveBeenCalledWith(
      NOTIFICATION_JOBS.SEND_ALERT_WEBHOOK,
      expect.objectContaining({
        notificationLogId: 'log-1',
        channel: 'SLACK',
        encryptedUrl: 'encrypted-url',
        text: 'DNS changed\n\nSPF changed',
      }),
      { jobId: 'notify-webhook-log-1' },
    );
  });

  it('retries transient webhook delivery failures and records success after retry', async () => {
    const update = jest.fn().mockResolvedValue({});
    const prisma = {
      notification_logs: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'log-1', status: 'QUEUED' }),
        update,
      },
    } as unknown as PrismaService;
    const webhookChannels = {
      send: jest
        .fn()
        .mockRejectedValueOnce(new Error('temporary provider failure'))
        .mockResolvedValueOnce(undefined),
    } as unknown as WebhookChannelService;
    const processor = new NotificationsProcessor(
      prisma,
      {
        sendEmail: (jest.fn() as SendEmailMock).mockResolvedValue({
          providerMessageId: 'unused',
          accepted: true,
          status: 'SENT',
        }),
      },
      webhookChannels,
    );
    const job = {
      name: NOTIFICATION_JOBS.SEND_ALERT_WEBHOOK,
      data: {
        notificationLogId: 'log-1',
        channel: 'SLACK',
        encryptedUrl: 'encrypted-url',
        text: 'Alert',
        correlationId: 'correlation-1',
        idempotencyKey: 'notify-webhook-log-1',
        requestedAt: new Date().toISOString(),
      } satisfies SendAlertWebhookPayload,
      opts: { attempts: 3 },
      attemptsMade: 0,
    } as unknown as Job<SendAlertWebhookPayload>;

    await expect(processor.process(job)).rejects.toThrow(
      'temporary provider failure',
    );
    expect(update).toHaveBeenLastCalledWith({
      where: { id: 'log-1' },
      data: { status: 'QUEUED', error: 'temporary provider failure' },
    });

    job.attemptsMade = 1;
    await expect(processor.process(job)).resolves.toEqual({ outcome: 'sent' });
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: 'log-1' },
        data: asMatcher(
          expect.objectContaining({ status: 'SENT', error: null }),
        ),
      }),
    );
  });

  it('retries transient email-provider failures instead of completing the job', async () => {
    const updateLog = jest.fn().mockResolvedValue({});
    const updateAlert = jest.fn().mockResolvedValue({});
    const prisma = {
      notification_logs: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'log-email', status: 'QUEUED' }),
        update: updateLog,
      },
      alerts: { updateMany: updateAlert },
    } as unknown as PrismaService;
    const emailProvider: EmailProvider = {
      sendEmail: (jest.fn() as SendEmailMock)
        .mockResolvedValueOnce({
          providerMessageId: 'temporary-failure',
          accepted: false,
          status: 'FAILED',
        })
        .mockResolvedValueOnce({
          providerMessageId: 'email-message-1',
          accepted: true,
          status: 'SENT',
        }),
    };
    const processor = new NotificationsProcessor(prisma, emailProvider);
    const job = {
      name: NOTIFICATION_JOBS.SEND_ALERT_EMAIL,
      data: {
        notificationLogId: 'log-email',
        alertId: 'alert-email',
        userId: 'user-1',
        email: 'owner@example.com',
        subject: 'Security alert',
        textBody: 'Alert details',
        correlationId: 'correlation-email',
        idempotencyKey: 'notify-log-email',
        requestedAt: new Date().toISOString(),
      } satisfies SendAlertEmailPayload,
      opts: { attempts: 3 },
      attemptsMade: 0,
    } as unknown as Job<SendAlertEmailPayload>;

    await expect(processor.process(job)).rejects.toThrow(
      'Email delivery failed',
    );
    expect(updateLog).toHaveBeenLastCalledWith({
      where: { id: 'log-email' },
      data: { status: 'QUEUED', error: 'Email delivery failed' },
    });
    expect(updateAlert).not.toHaveBeenCalled();

    job.attemptsMade = 1;
    await expect(processor.process(job)).resolves.toEqual({ outcome: 'sent' });
    expect(updateAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'alert-email', status: 'PENDING' },
        data: asMatcher(expect.objectContaining({ status: 'SENT' })),
      }),
    );
  });
});
