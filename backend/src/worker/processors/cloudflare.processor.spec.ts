/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access */
import { Job, UnrecoverableError } from 'bullmq';
import { CloudflareVerifyChangePayload } from '../../infrastructure/queue/queue.types';
import { CloudflareService } from '../../modules/cloudflare/application/cloudflare.service';
import { CloudflareProcessor } from './cloudflare.processor';

const valid: CloudflareVerifyChangePayload = {
  changeId: 'c1',
  workspaceId: 'w1',
  domainId: 'd1',
  correlationId: 'corr',
  idempotencyKey: 'cf-verify-c1',
  requestedAt: new Date().toISOString(),
};

function job(
  data: unknown,
  attemptsMade = 0,
  attempts = 6,
  name = 'cloudflare.verify-change',
) {
  return {
    id: 'j1',
    name,
    data,
    attemptsMade,
    opts: { attempts },
  } as unknown as Job<CloudflareVerifyChangePayload>;
}

describe('CloudflareProcessor', () => {
  const recheck = jest.fn();
  const processor = new CloudflareProcessor({
    recheckChange: recheck,
  } as unknown as CloudflareService);
  beforeEach(() => recheck.mockReset());

  it('returns the outcome of a final result', async () => {
    recheck.mockResolvedValue('VERIFIED');
    await expect(processor.process(job(valid))).resolves.toEqual({
      outcome: 'VERIFIED',
    });
    expect(recheck).toHaveBeenCalledWith('c1', { final: false });
  });

  it('throws on RETRY so BullMQ backs off, and flags only the last attempt as final', async () => {
    recheck.mockResolvedValue('RETRY');
    await expect(processor.process(job(valid, 0))).rejects.toThrow(
      /not confirmed/,
    );
    await expect(processor.process(job(valid, 5))).rejects.toThrow(
      /not confirmed/,
    );
    expect(recheck.mock.calls.map((c) => c[1])).toEqual([
      { final: false },
      { final: true },
    ]);
  });

  it('treats a skipped (already resolved) change as success', async () => {
    recheck.mockResolvedValue('SKIPPED');
    await expect(processor.process(job(valid))).resolves.toEqual({
      outcome: 'SKIPPED',
    });
  });

  it.each([
    [{ ...valid, changeId: undefined }],
    [{ ...valid, domainId: 5 }],
    [null],
  ])(
    'rejects invalid payloads permanently without touching DNS %#',
    async (data) => {
      await expect(processor.process(job(data))).rejects.toBeInstanceOf(
        UnrecoverableError,
      );
      expect(recheck).not.toHaveBeenCalled();
    },
  );

  it('rejects unknown job names permanently', async () => {
    await expect(
      processor.process(job(valid, 0, 6, 'other.job')),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });
});
