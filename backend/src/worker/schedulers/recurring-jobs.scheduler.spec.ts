import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import {
  DIAGNOSTICS_JOBS,
  MONITORING_JOBS,
  NOTIFICATION_JOBS,
  PUBLIC_SCAN_JOBS,
} from '../../infrastructure/queue/queue.constants';
import { RedisService } from '../../infrastructure/redis/redis.service';
import {
  DIAGNOSTICS_HEARTBEAT_SCHEDULER_ID,
  MONITORING_SCAN_TICK_SCHEDULER_ID,
  PUBLIC_SCANS_CLEANUP_SCHEDULER_ID,
  RecurringJobsScheduler,
  WEEKLY_SUMMARY_SCHEDULER_ID,
} from './recurring-jobs.scheduler';

const queueStub = (upsert = jest.fn().mockResolvedValue(undefined)) =>
  ({ upsertJobScheduler: upsert }) as unknown as Queue;

class TestScheduler extends RecurringJobsScheduler {
  protected override sleep(): Promise<void> {
    return Promise.resolve();
  }
}

function build(
  queues: Partial<Record<'diag' | 'pub' | 'maint' | 'notif', Queue>>,
  ping: jest.Mock,
  nodeEnv?: string,
) {
  return new TestScheduler(
    queues.diag ?? queueStub(),
    queues.pub ?? queueStub(),
    { ping } as unknown as RedisService,
    queueStub(),
    queues.notif ?? queueStub(),
    queueStub(),
    queueStub(),
    queueStub(),
    queues.maint ?? queueStub(),
    { get: () => nodeEnv } as unknown as ConfigService,
  );
}

describe('RecurringJobsScheduler', () => {
  it('registers recurring jobs via upsertJobScheduler when Redis is reachable', async () => {
    const upsertDiag = jest.fn().mockResolvedValue(undefined);
    const upsertPublic = jest.fn().mockResolvedValue(undefined);
    const scheduler = build(
      { diag: queueStub(upsertDiag), pub: queueStub(upsertPublic) },
      jest.fn().mockResolvedValue(true),
    );
    await scheduler.onModuleInit();

    expect(upsertDiag).toHaveBeenCalledWith(
      DIAGNOSTICS_HEARTBEAT_SCHEDULER_ID,
      { every: 15 * 60 * 1_000 },
      expect.objectContaining({
        name: DIAGNOSTICS_JOBS.RECURRING_HEARTBEAT,
      }),
    );
    expect(upsertPublic).toHaveBeenCalledWith(
      PUBLIC_SCANS_CLEANUP_SCHEDULER_ID,
      { every: 60 * 60 * 1_000 },
      expect.objectContaining({
        name: PUBLIC_SCAN_JOBS.CLEANUP_EXPIRED_SCANS,
      }),
    );
  });

  it('tolerates an unreachable Redis only under NODE_ENV=test', async () => {
    const upsertDiag = jest.fn();
    const scheduler = build(
      { diag: queueStub(upsertDiag) },
      jest.fn().mockResolvedValue(false),
      'test',
    );
    await expect(scheduler.onModuleInit()).resolves.toBeUndefined();
    expect(upsertDiag).not.toHaveBeenCalled();
  });

  it('retries and then fails the boot when Redis stays unreachable outside tests', async () => {
    const ping = jest.fn().mockResolvedValue(false);
    const upsertDiag = jest.fn();
    const scheduler = build(
      { diag: queueStub(upsertDiag) },
      ping,
      'production',
    );
    await expect(scheduler.onModuleInit()).rejects.toThrow(
      /registration failed after 8 attempts/,
    );
    expect(ping).toHaveBeenCalledTimes(8);
    expect(upsertDiag).not.toHaveBeenCalled();
  });

  it('registers monitoring ticks and weekly summaries with stable scheduler IDs', async () => {
    const monitoringUpsert = jest.fn().mockResolvedValue(undefined);
    const notificationsUpsert = jest.fn().mockResolvedValue(undefined);
    const scheduler = build(
      {
        maint: queueStub(monitoringUpsert),
        notif: queueStub(notificationsUpsert),
      },
      jest.fn().mockResolvedValue(true),
    );

    await scheduler.onModuleInit();

    expect(monitoringUpsert).toHaveBeenCalledWith(
      MONITORING_SCAN_TICK_SCHEDULER_ID,
      { every: 15 * 60 * 1_000 },
      expect.objectContaining({ name: MONITORING_JOBS.SCAN_TICK }),
    );
    expect(notificationsUpsert).toHaveBeenCalledWith(
      WEEKLY_SUMMARY_SCHEDULER_ID,
      { pattern: '0 8 * * 1', tz: 'Europe/London' },
      expect.objectContaining({ name: NOTIFICATION_JOBS.SEND_WEEKLY_SUMMARY }),
    );
  });
});
