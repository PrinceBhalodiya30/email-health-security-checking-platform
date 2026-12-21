import { Queue } from 'bullmq';
import { RETENTION_JOBS } from '../../infrastructure/queue/queue.constants';
import { RedisService } from '../../infrastructure/redis/redis.service';
import {
  RecurringJobsScheduler,
  RETENTION_PURGE_SCHEDULER_ID,
} from './recurring-jobs.scheduler';

describe('RecurringJobsScheduler retention registration', () => {
  it('registers a daily retention.purge schedule on the retention queue', async () => {
    const noop = { upsertJobScheduler: jest.fn() } as unknown as Queue;
    const upsertRetention = jest.fn().mockResolvedValue(undefined);
    const scheduler = new RecurringJobsScheduler(
      noop,
      noop,
      { ping: jest.fn().mockResolvedValue(true) } as unknown as RedisService,
      noop,
      noop,
      noop,
      { upsertJobScheduler: upsertRetention } as unknown as Queue,
      noop,
      noop,
    );
    await scheduler.registerSchedules();

    expect(upsertRetention).toHaveBeenCalledWith(
      RETENTION_PURGE_SCHEDULER_ID,
      { pattern: '30 2 * * *', tz: 'Europe/London' },
      expect.objectContaining({
        name: RETENTION_JOBS.PURGE,
        data: expect.objectContaining({ batchSize: 500 }) as unknown,
      }),
    );
  });
});
