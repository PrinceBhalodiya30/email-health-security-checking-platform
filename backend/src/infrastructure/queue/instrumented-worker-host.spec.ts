import { Logger } from '@nestjs/common';
import { MetadataScanner, Reflector } from '@nestjs/core';
import { Job, UnrecoverableError } from 'bullmq';
import { withAuditContext } from '../../common/audit/with-audit-context';
import {
  getRequestContext,
  runWithRequestContext,
} from '../../common/context/request-context';
import { RetentionProcessor } from '../../worker/processors/retention.processor';
import { InstrumentedWorkerHost } from './instrumented-worker-host';
import { buildJobPayload } from './job-payload';

class Probe extends InstrumentedWorkerHost<
  Job,
  { seen: unknown; row: unknown }
> {
  protected runJob(job: Job) {
    void job;
    return Promise.resolve({
      seen: getRequestContext(),
      row: withAuditContext({ action: 'x.y', entity_type: 'e' }),
    });
  }
}

const job = (over: Partial<Job> & { data?: unknown } = {}) =>
  ({
    id: 'j1',
    name: 'run',
    queueName: 'monitoring',
    attemptsMade: 0,
    opts: { attempts: 3 },
    data: {
      correlationId: 'req-5',
      email: 'person@example.com',
      token: 'SECRET',
    },
    ...over,
  }) as unknown as Job;

const handler = (proto: object, name: string): (() => void) =>
  Reflect.get(proto, name) as () => void;

describe('InstrumentedWorkerHost', () => {
  const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
  const debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
  const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  beforeEach(() => jest.clearAllMocks());
  afterAll(() => jest.restoreAllMocks());

  it('runs the handler inside the job context and stamps audit rows with the correlation id', async () => {
    const res = await new Probe().process(job());
    expect(res.seen).toMatchObject({
      requestId: 'req-5',
      correlationId: 'req-5',
      jobId: 'j1',
      queue: 'monitoring',
      attempt: 1,
    });
    expect(res.row).toMatchObject({ request_id: 'req-5' });
  });

  it('carries the HTTP request id across the queue into the worker', async () => {
    const payload = runWithRequestContext(
      { requestId: 'http-req-1', correlationId: 'http-req-1' },
      () => buildJobPayload({ idempotencyKey: 'k' }),
    );
    // The worker runs later, outside the request's async context.
    const res = await new Probe().process(job({ data: payload }));
    expect(res.row).toMatchObject({ request_id: 'http-req-1' });
  });

  it('logs completion at info, and scheduler ticks at debug', () => {
    const host = new Probe();
    host.logJobCompleted(job());
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'job_completed',
        correlationId: 'req-5',
      }),
    );
    host.logJobCompleted(job({ data: { correlationId: 'scheduled-tick' } }));
    expect(debug).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('logs a retryable failure as a warning and a final failure as an error', () => {
    const host = new Probe();
    host.logJobFailed(job({ attemptsMade: 1 }), new Error('boom'));
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'job_retry_scheduled',
        willRetry: true,
      }),
    );
    host.logJobFailed(job({ attemptsMade: 3 }), new Error('boom'));
    host.logJobFailed(job({ attemptsMade: 1 }), new UnrecoverableError('bad'));
    expect(error).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'job_failed', willRetry: false }),
    );
  });

  it('never logs the job payload', () => {
    const host = new Probe();
    host.logJobCompleted(job());
    host.logJobFailed(job({ attemptsMade: 3 }), new Error('boom'));
    const all = JSON.stringify([...log.mock.calls, ...error.mock.calls]);
    expect(all).not.toContain('person@example.com');
    expect(all).not.toContain('SECRET');
  });

  it('handles a failed event with no job', () => {
    expect(() =>
      new Probe().logJobFailed(undefined, new Error('x')),
    ).not.toThrow();
  });

  it('is discoverable by the BullMQ explorer on a real processor subclass', () => {
    // The explorer walks the prototype chain with MetadataScanner and reads
    // this metadata key from each method.
    const WORKER_EVENT_KEY = 'bullmq:worker_events_metadata';
    const reflector = new Reflector();
    const proto = RetentionProcessor.prototype;
    const methods = new MetadataScanner().getAllMethodNames(proto);
    expect(methods).toEqual(
      expect.arrayContaining(['logJobCompleted', 'logJobFailed']),
    );
    expect(
      reflector.get(WORKER_EVENT_KEY, handler(proto, 'logJobFailed')),
    ).toMatchObject({
      eventName: 'failed',
    });
    expect(
      reflector.get(WORKER_EVENT_KEY, handler(proto, 'logJobCompleted')),
    ).toMatchObject({ eventName: 'completed' });
  });
});
