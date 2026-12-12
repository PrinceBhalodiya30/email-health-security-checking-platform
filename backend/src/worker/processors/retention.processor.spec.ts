import { Job, UnrecoverableError } from 'bullmq';
import { RetentionPurgePayload } from '../../infrastructure/queue/queue.types';
import { RetentionService } from '../../modules/retention/application/retention.service';
import { RetentionProcessor } from './retention.processor';

function job(name: string, data: unknown): Job<RetentionPurgePayload> {
  return { id: '1', name, data } as unknown as Job<RetentionPurgePayload>;
}

describe('RetentionProcessor', () => {
  const purge = jest.fn().mockResolvedValue({ sessions: 2 });
  const processor = new RetentionProcessor({
    purge,
  } as unknown as RetentionService);
  const valid = {
    correlationId: 'c',
    idempotencyKey: 'k',
    requestedAt: new Date().toISOString(),
    batchSize: 500,
  };

  beforeEach(() => purge.mockClear());

  it('runs the purge for a valid payload', async () => {
    await expect(
      processor.process(job('retention.purge', valid)),
    ).resolves.toEqual({ outcome: 'PURGED', counts: { sessions: 2 } });
    expect(purge).toHaveBeenCalledWith(expect.any(Date), 500);
  });

  it.each([
    { ...valid, batchSize: 0 },
    { ...valid, batchSize: 99999 },
    { ...valid, correlationId: undefined },
  ])('rejects invalid payloads permanently', async (data) => {
    await expect(
      processor.process(job('retention.purge', data)),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(purge).not.toHaveBeenCalled();
  });

  it('rejects unknown job names permanently', async () => {
    await expect(
      processor.process(job('retention.other', valid)),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });
});
