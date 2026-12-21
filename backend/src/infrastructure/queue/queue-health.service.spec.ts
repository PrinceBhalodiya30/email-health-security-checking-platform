import { Queue } from 'bullmq';
import { RedisService } from '../redis/redis.service';
import {
  ALL_QUEUE_NAMES,
  CLOUDFLARE_QUEUE,
  DONE_FOR_YOU_QUEUE,
  RETENTION_QUEUE,
} from './queue.constants';
import { QueueHealthService } from './queue-health.service';

function fakeQueue(name: string): Queue {
  return {
    name,
    getJobCounts: jest.fn().mockResolvedValue({ waiting: 0, failed: 0 }),
    getFailed: jest.fn().mockResolvedValue([]),
    isPaused: jest.fn().mockResolvedValue(false),
    getJobs: jest.fn().mockResolvedValue([]),
    getJobSchedulers: jest.fn().mockResolvedValue([]),
    getJob: jest.fn().mockResolvedValue(null),
  } as unknown as Queue;
}

describe('QueueHealthService (BE-04)', () => {
  const q = Object.fromEntries(
    ALL_QUEUE_NAMES.map((n) => [n, fakeQueue(n)]),
  ) as Record<(typeof ALL_QUEUE_NAMES)[number], Queue>;
  const service = new QueueHealthService(
    { ping: jest.fn().mockResolvedValue(true) } as unknown as RedisService,
    q.diagnostics,
    q['public-scans'],
    q.monitoring,
    q.notifications,
    q['dmarc-reports'],
    q.retention,
    q.cloudflare,
    q['done-for-you'],
    q['monitoring-maintenance'],
  );

  it('registers every queue in ALL_QUEUE_NAMES, including the formerly blind ones', () => {
    expect(ALL_QUEUE_NAMES).toEqual(
      expect.arrayContaining([
        RETENTION_QUEUE,
        CLOUDFLARE_QUEUE,
        DONE_FOR_YOU_QUEUE,
      ]),
    );
    expect(ALL_QUEUE_NAMES).toHaveLength(9);
  });

  it('reports health for all 9 queues', async () => {
    const snapshot = await service.getAllQueuesHealth();
    expect(snapshot.redisConnected).toBe(true);
    expect(snapshot.queues.map((e) => e.queueName).sort()).toEqual(
      [...ALL_QUEUE_NAMES].sort(),
    );
  });

  it.each([RETENTION_QUEUE, CLOUDFLARE_QUEUE, DONE_FOR_YOU_QUEUE])(
    'can look up (and so retry from) the %s queue',
    async (name) => {
      await expect(service.retryFailedJob(name, 'nope')).rejects.toThrow(
        'Job not found.',
      );
    },
  );
});
