import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../infrastructure/database/prisma.service';
import { OperationalAlertService } from '../infrastructure/monitoring/operational-alert.service';
import {
  AllQueuesHealthSnapshot,
  QueueHealthService,
} from '../infrastructure/queue/queue-health.service';
import { OpsWatchdogService } from './ops-watchdog.service';

function snapshot(failedAt: number[], total: number): AllQueuesHealthSnapshot {
  return {
    redisConnected: true,
    queues: [
      {
        queueName: 'notifications',
        counts: { failed: total },
        isPaused: false,
        oldestWaitingAgeMs: null,
        schedulers: [],
        recentFailedJobs: failedAt.map((t, i) => ({
          id: String(i),
          name: 'job',
          failedReason: 'x',
          attemptsMade: 3,
          timestamp: t,
          failedAt: t,
        })),
      },
    ],
  };
}

function build(snap: AllQueuesHealthSnapshot) {
  const send = jest.fn().mockResolvedValue(true);
  const svc = new OpsWatchdogService(
    { send } as unknown as OperationalAlertService,
    {
      getAllQueuesHealth: jest.fn().mockResolvedValue(snap),
    } as unknown as QueueHealthService,
    {
      checkConnection: jest.fn().mockResolvedValue(true),
    } as unknown as PrismaService,
    new ConfigService({ ALERT_FAILED_JOBS_THRESHOLD: 5 }),
  );
  return { svc, send };
}

describe('OpsWatchdogService failed-job alerting', () => {
  const day = 24 * 3600_000;

  it('does not alert for many OLD failures', async () => {
    const old = Array.from({ length: 59 }, () => Date.now() - 2 * day);
    const { svc, send } = build(snapshot(old, 59));
    await svc.check();
    expect(send).not.toHaveBeenCalled();
  });

  it('alerts when failures burst within the last hour', async () => {
    const fresh = Array.from({ length: 6 }, () => Date.now() - 60_000);
    const { svc, send } = build(snapshot(fresh, 6));
    await svc.check();
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0] as [{ title: string }])[0].title).toContain(
      'notifications',
    );
  });
});
