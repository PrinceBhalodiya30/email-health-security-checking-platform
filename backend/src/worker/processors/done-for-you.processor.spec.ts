/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access */
import { Job } from 'bullmq';
import { DONE_FOR_YOU_JOBS } from '../../infrastructure/queue/queue.constants';
import { DoneForYouBackgroundService } from '../../modules/done-for-you/application/done-for-you-background.service';
import type { SendDoneForYouEmailPayload } from '../../infrastructure/queue/queue.types';
import { DoneForYouProcessor } from './done-for-you.processor';

const payload: SendDoneForYouEmailPayload = {
  orderId: 'ord-1',
  kind: 'DONE' as const,
  eventKey: '123',
  correlationId: 'corr',
  idempotencyKey: 'dfy-email-ord-1-DONE-123',
  requestedAt: new Date().toISOString(),
};

const job = (attemptsMade: number, attempts = 6) =>
  ({
    id: 'j1',
    name: DONE_FOR_YOU_JOBS.SEND_STATUS_EMAIL,
    data: payload,
    attemptsMade,
    opts: { attempts },
  }) as unknown as Job<SendDoneForYouEmailPayload>;

describe('DoneForYouProcessor status email', () => {
  const sendStatusEmail = jest.fn();
  const markEmailFailed = jest.fn();
  const processor = new DoneForYouProcessor({
    sendStatusEmail,
    markEmailFailed,
  } as unknown as DoneForYouBackgroundService);
  beforeEach(() => {
    sendStatusEmail.mockReset();
    markEmailFailed.mockReset().mockResolvedValue(undefined);
  });

  it('lets BullMQ retry without a marker until the last attempt', async () => {
    sendStatusEmail.mockRejectedValue(new Error('provider down'));
    await expect(processor.process(job(0))).rejects.toThrow('provider down');
    expect(markEmailFailed).not.toHaveBeenCalled();
  });

  it('leaves a durable retry marker for the sweep when attempts run out', async () => {
    sendStatusEmail.mockRejectedValue(new Error('provider down'));
    await expect(processor.process(job(5))).rejects.toThrow('provider down');
    expect(markEmailFailed).toHaveBeenCalledWith('ord-1', 'DONE', '123');
  });

  it('records nothing when the email is sent', async () => {
    sendStatusEmail.mockResolvedValue({ outcome: 'sent' });
    await expect(processor.process(job(0))).resolves.toEqual({
      outcome: 'sent',
    });
    expect(markEmailFailed).not.toHaveBeenCalled();
  });
});
