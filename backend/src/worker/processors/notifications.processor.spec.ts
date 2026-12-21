import { UnrecoverableError } from 'bullmq';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { EmailProvider } from '../../infrastructure/email/email-provider.interface';
import {
  DEFAULT_JOB_TIMEOUT_MS,
  NOTIFICATION_JOBS,
} from '../../infrastructure/queue/queue.constants';
import { TransientJobError } from '../../infrastructure/queue/queue-error.classifier';
import { NotificationsProcessor } from './notifications.processor';

type NotifJob = Parameters<NotificationsProcessor['process']>[0];

describe('NotificationsProcessor (BE-05)', () => {
  const logs = {
    findUnique: jest.fn(),
    update: jest.fn(),
    findMany: jest.fn(),
  };
  const alerts = { updateMany: jest.fn() };
  const sendEmail = jest.fn();
  const processor = new NotificationsProcessor(
    { notification_logs: logs, alerts } as unknown as PrismaService,
    { sendEmail } satisfies EmailProvider,
  );

  const payload = {
    notificationLogId: 'log-1',
    alertId: 'alert-1',
    userId: 'u1',
    email: 'a@example.com',
    subject: 'Alert',
    textBody: 'body',
    correlationId: 'corr',
    idempotencyKey: 'notify-log-1',
    requestedAt: new Date().toISOString(),
  };
  const emailJob = (
    data: Record<string, unknown> = payload,
    attemptsMade = 0,
    attempts = 3,
  ) =>
    ({
      id: 'j1',
      name: NOTIFICATION_JOBS.SEND_ALERT_EMAIL,
      data,
      attemptsMade,
      opts: { attempts },
    }) as unknown as NotifJob;

  beforeEach(() => {
    jest.resetAllMocks();
    logs.findUnique.mockResolvedValue({ id: 'log-1', status: 'QUEUED' });
    logs.update.mockResolvedValue({});
    logs.findMany.mockResolvedValue([{ status: 'SENT' }]);
    alerts.updateMany.mockResolvedValue({ count: 1 });
  });

  it.each([{ correlationId: '' }, { idempotencyKey: '' }])(
    'rejects a payload missing %o permanently, before any work',
    async (override) => {
      await expect(
        processor.process(emailJob({ ...payload, ...override })),
      ).rejects.toBeInstanceOf(UnrecoverableError);
      expect(sendEmail).not.toHaveBeenCalled();
    },
  );

  it('sends and records SENT on success', async () => {
    sendEmail.mockResolvedValue({
      accepted: true,
      status: 'SENT',
      providerMessageId: 'pm1',
    });
    await expect(processor.process(emailJob())).resolves.toEqual({
      outcome: 'sent',
    });
    expect(logs.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'SENT' }) as unknown,
      }),
    );
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'notify-log-1' }),
    );
  });

  it('marks the alert FAILED only when no sibling delivery is sent or still queued', async () => {
    sendEmail.mockResolvedValue({ accepted: false, status: 'FAILED' });
    logs.findMany.mockResolvedValue([{ status: 'FAILED' }, { status: 'SENT' }]);
    await expect(
      processor.process(emailJob(payload, 2)),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(alerts.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'SENT' }) as unknown,
      }),
    );
    expect(alerts.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'FAILED' } }),
    );
  });

  it('throws a transient error and re-queues the log while retries remain', async () => {
    sendEmail.mockResolvedValue({ accepted: false, status: 'FAILED' });
    await expect(
      processor.process(emailJob(payload, 0)),
    ).rejects.toBeInstanceOf(TransientJobError);
    expect(logs.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'QUEUED' }) as unknown,
      }),
    );
    expect(alerts.updateMany).not.toHaveBeenCalled();
  });

  it('fails the job (not "completed") and marks DB FAILED when retries are exhausted', async () => {
    sendEmail.mockResolvedValue({ accepted: false, status: 'FAILED' });
    logs.findMany.mockResolvedValue([{ status: 'FAILED' }]);
    await expect(
      processor.process(emailJob(payload, 2)),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(logs.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED' }) as unknown,
      }),
    );
    expect(alerts.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'FAILED' } }),
    );
  });

  it('treats NOT_CONFIGURED as permanent on the first attempt', async () => {
    sendEmail.mockResolvedValue({ accepted: false, status: 'NOT_CONFIGURED' });
    logs.findMany.mockResolvedValue([{ status: 'FAILED' }]);
    await expect(
      processor.process(emailJob(payload, 0)),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('skips already-sent logs without sending again (idempotent)', async () => {
    logs.findUnique.mockResolvedValue({ id: 'log-1', status: 'SENT' });
    await expect(processor.process(emailJob())).resolves.toEqual({
      outcome: 'skipped_already_sent',
    });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('fails with a transient timeout error when the provider hangs', async () => {
    jest.useFakeTimers();
    try {
      sendEmail.mockReturnValue(new Promise(() => undefined));
      const result = processor.process(emailJob());
      const assertion =
        expect(result).rejects.toBeInstanceOf(TransientJobError);
      await jest.advanceTimersByTimeAsync(DEFAULT_JOB_TIMEOUT_MS + 1);
      await assertion;
    } finally {
      jest.useRealTimers();
    }
  });
});
