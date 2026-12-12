/* eslint-disable @typescript-eslint/no-unsafe-assignment -- jest asymmetric matchers are typed any */
import { ConflictException, NotFoundException } from '@nestjs/common';
import { Queue } from 'bullmq';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { NotificationsService } from './notifications.service';

const failedEmailLog = {
  id: 'log-1',
  status: 'FAILED',
  channel: 'EMAIL',
  alert_id: 'alert-1',
  user_id: 'user-1',
  email: 'owner@example.com',
  subject: '[HIGH] SPF broke',
};

function build(log: unknown, claimCount = 1) {
  const prisma = {
    notification_logs: {
      findUnique: jest.fn().mockResolvedValue(log),
      updateMany: jest.fn().mockResolvedValue({ count: claimCount }),
      update: jest.fn(),
    },
    alerts: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'alert-1',
        status: 'SENT',
        title: 'SPF broke',
        body: 'b',
        severity: 'HIGH',
        type: 'CHECK_FAILED',
      }),
    },
  };
  const oldJob = { remove: jest.fn() };
  const queue = { add: jest.fn(), getJob: jest.fn().mockResolvedValue(oldJob) };
  const service = new NotificationsService(
    prisma as unknown as PrismaService,
    queue as unknown as Queue,
  );
  return { service, prisma, queue, oldJob };
}

describe('NotificationsService.retryNotificationLog', () => {
  it('removes the failed job, re-queues under the same deterministic id', async () => {
    const { service, queue, oldJob, prisma } = build(failedEmailLog);
    const res = await service.retryNotificationLog('log-1');
    expect(res).toEqual({ id: 'log-1', channel: 'EMAIL', status: 'QUEUED' });
    expect(prisma.notification_logs.updateMany).toHaveBeenCalledWith({
      where: { id: 'log-1', status: 'FAILED' },
      data: expect.objectContaining({ status: 'QUEUED', error: null }),
    });
    expect(oldJob.remove).toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ notificationLogId: 'log-1' }),
      { jobId: 'notify-log-1' },
    );
  });

  it.each(['QUEUED', 'SENT', 'DELIVERED', 'BOUNCED'])(
    'refuses to retry a %s notification',
    async (status) => {
      const { service, queue } = build({ ...failedEmailLog, status });
      await expect(service.retryNotificationLog('log-1')).rejects.toThrow(
        ConflictException,
      );
      expect(queue.add).not.toHaveBeenCalled();
    },
  );

  it('404s for an unknown log', async () => {
    const { service } = build(null);
    await expect(service.retryNotificationLog('x')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('does not enqueue twice when another request already claimed the retry', async () => {
    const { service, queue } = build(failedEmailLog, 0);
    await expect(service.retryNotificationLog('log-1')).rejects.toThrow(
      ConflictException,
    );
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('returns the log to FAILED and reports 503 when the queue is down', async () => {
    const { service, queue, prisma } = build(failedEmailLog);
    queue.add.mockRejectedValue(new Error('redis down'));
    await expect(service.retryNotificationLog('log-1')).rejects.toThrow(
      'queue is unavailable',
    );
    expect(prisma.notification_logs.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'log-1', status: 'QUEUED' },
      data: expect.objectContaining({ status: 'FAILED' }),
    });
  });
});
