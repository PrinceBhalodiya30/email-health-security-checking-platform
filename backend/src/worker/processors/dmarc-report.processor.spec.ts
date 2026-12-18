import { UnrecoverableError } from 'bullmq';
import {
  DMARC_IMPORT_JOB_TIMEOUT_MS,
  DMARC_REPORT_JOBS,
} from '../../infrastructure/queue/queue.constants';
import { DmarcService } from '../../modules/dmarc/application/dmarc.service';
import { DmarcReportProcessor } from './dmarc-report.processor';

type DmarcJob = Parameters<DmarcReportProcessor['process']>[0];

describe('DmarcReportProcessor reprocess job', () => {
  const reprocessDomain = jest.fn();
  const processor = new DmarcReportProcessor({
    reprocessDomain,
  } as unknown as DmarcService);
  const job = (data: Record<string, unknown>) =>
    ({ name: DMARC_REPORT_JOBS.REPROCESS_DOMAIN, data }) as unknown as DmarcJob;
  const valid = {
    domainId: 'd1',
    requestedBefore: '2026-12-12T00:00:00.000Z',
    batchNumber: 0,
    correlationId: 'c',
    idempotencyKey: 'k',
  };

  beforeEach(() => reprocessDomain.mockReset());

  it('runs the domain reprocess with parsed inputs', async () => {
    reprocessDomain.mockResolvedValue({
      outcome: 'REPROCESSED',
      reprocessed: 3,
      failedKept: 0,
      remaining: 0,
    });
    const res = await processor.process(job(valid));
    expect(reprocessDomain).toHaveBeenCalledWith({
      domainId: 'd1',
      requestedBefore: new Date('2026-12-12T00:00:00.000Z'),
      batchNumber: 0,
    });
    expect(res).toEqual({
      outcome: 'REPROCESSED',
      reprocessed: 3,
      remaining: 0,
    });
  });

  it.each([
    { domainId: '' },
    { requestedBefore: 'not-a-date' },
    { batchNumber: 1.5 },
    { correlationId: '' },
  ])('rejects an invalid payload permanently (%o)', async (override) => {
    await expect(
      processor.process(job({ ...valid, ...override })),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(reprocessDomain).not.toHaveBeenCalled();
  });
});

describe('DmarcReportProcessor process-import job (BE-06)', () => {
  const processImport = jest.fn();
  const processor = new DmarcReportProcessor({
    processImport,
  } as unknown as DmarcService);
  const payload = {
    importId: 'i1',
    domainId: 'd1',
    userId: 'u1',
    correlationId: 'c',
    idempotencyKey: 'k',
  };
  const job = (attemptsMade: number, attempts = 3) =>
    ({
      id: 'j1',
      name: DMARC_REPORT_JOBS.PROCESS_IMPORT,
      data: payload,
      attemptsMade,
      opts: { attempts },
    }) as unknown as DmarcJob;

  beforeEach(() => processImport.mockReset());

  it.each([
    [0, false],
    [1, false],
    [2, true],
  ])('attemptsMade=%i -> finalAttempt=%s', async (attemptsMade, expected) => {
    processImport.mockResolvedValue({ outcome: 'PROCESSED' });
    await processor.process(job(attemptsMade));
    expect(processImport).toHaveBeenCalledWith('i1', {
      finalAttempt: expected,
    });
  });

  it('fails the job with a transient error when processing exceeds the timeout', async () => {
    jest.useFakeTimers();
    try {
      processImport.mockReturnValue(new Promise(() => undefined));
      const result = processor.process(job(0));
      const assertion = expect(result).rejects.toThrow(/timed out after/);
      await jest.advanceTimersByTimeAsync(DMARC_IMPORT_JOB_TIMEOUT_MS + 1);
      await assertion;
    } finally {
      jest.useRealTimers();
    }
  });
});
