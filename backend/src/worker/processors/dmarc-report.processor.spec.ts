import { Job, UnrecoverableError } from 'bullmq';
import { DMARC_REPORT_JOBS } from '../../infrastructure/queue/queue.constants';
import { DmarcService } from '../../modules/dmarc/application/dmarc.service';
import { DmarcReportProcessor } from './dmarc-report.processor';

describe('DmarcReportProcessor reprocess job', () => {
  const reprocessDomain = jest.fn();
  const processor = new DmarcReportProcessor({
    reprocessDomain,
  } as unknown as DmarcService);
  const job = (data: Record<string, unknown>) =>
    ({ name: DMARC_REPORT_JOBS.REPROCESS_DOMAIN, data }) as unknown as Job;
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
