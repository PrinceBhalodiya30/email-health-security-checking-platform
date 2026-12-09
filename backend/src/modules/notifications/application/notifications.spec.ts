import { NotFoundException } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { EmailProvider } from '../../../infrastructure/email/email-provider.interface';
import { NOTIFICATION_JOBS } from '../../../infrastructure/queue/queue.constants';
import {
  SendAlertEmailPayload,
  SendWeeklySummaryPayload,
} from '../../../infrastructure/queue/queue.types';
import { NotificationsProcessor } from '../../../worker/processors/notifications.processor';
import { NotificationsService } from './notifications.service';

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
    } as never);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          user_id: 'user-1',
          domain_id: 'dom-1',
        }),
      }),
    );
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

  it('sends weekly summaries only for opted-in users and marks unavailable DMARC metrics honestly', async () => {
    const prisma = {
      notification_preferences: {
        findMany: jest.fn().mockResolvedValue([
          {
            users: {
              id: 'user-1',
              email: 'owner@example.com',
              deleted_at: null,
              domains: [
                {
                  id: 'dom-1',
                  name: 'mystore.com',
                  current_score: 82,
                  current_grade: 'B',
                  alerts: [{ id: 'alert-1' }],
                },
              ],
            },
          },
        ]),
      },
      notification_logs: {
        create: jest.fn().mockResolvedValue({ id: 'summary-log-1' }),
        update: jest.fn().mockResolvedValue({}),
      },
    } as unknown as PrismaService;
    const emailProvider: EmailProvider = {
      sendEmail: jest.fn().mockResolvedValue({
        accepted: true,
        status: 'SENT',
        providerMessageId: 'summary-message-1',
      }),
    };
    const processor = new NotificationsProcessor(prisma, emailProvider);

    const result = await processor.process({
      name: NOTIFICATION_JOBS.SEND_WEEKLY_SUMMARY,
      data: {
        batchSize: 100,
        correlationId: 'summary-1',
        idempotencyKey: 'weekly-summary',
        requestedAt: new Date().toISOString(),
      } as SendWeeklySummaryPayload,
    } as unknown as Job<SendWeeklySummaryPayload>);

    expect(result).toEqual({ outcome: 'weekly_summary_complete', sent: 1 });
    expect(emailProvider.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'owner@example.com',
        textBody: expect.stringContaining(
          'DMARC aggregate volume and pass rate are unavailable',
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
    const res = await processor.process({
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
    } as unknown as Job<SendAlertEmailPayload>);

    expect(res.outcome).toBe('failed');
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'log-1' },
      data: { status: 'FAILED', error: 'Email provider is NOT_CONFIGURED' },
    });
  });
});
