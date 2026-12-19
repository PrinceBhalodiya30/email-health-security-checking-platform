import { getRequestContext } from '../../common/context/request-context';
import { runWithJobContext, sanitizeCorrelationId } from './job-context';

describe('runWithJobContext', () => {
  it('exposes the payload correlation id, job id, queue and 1-based attempt', () => {
    const ctx = runWithJobContext(
      {
        id: 42,
        queueName: 'monitoring',
        attemptsMade: 1,
        data: { correlationId: 'req-9' },
      },
      () => getRequestContext(),
    );
    expect(ctx).toEqual({
      requestId: 'req-9',
      correlationId: 'req-9',
      jobId: '42',
      queue: 'monitoring',
      attempt: 2,
    });
  });

  it('falls back to a job-derived id when the payload has none', () => {
    const ctx = runWithJobContext({ id: 'abc', data: {} }, () =>
      getRequestContext(),
    );
    expect(ctx?.correlationId).toBe('job-abc');
  });

  it('does not leak the context after the callback', () => {
    runWithJobContext({ id: 1, data: { correlationId: 'x' } }, () => undefined);
    expect(getRequestContext()).toBeUndefined();
  });

  it('sanitizes unsafe or oversized ids', () => {
    expect(sanitizeCorrelationId('a b\nc')).toBe('a_b_c');
    expect(sanitizeCorrelationId('x'.repeat(300))).toHaveLength(128);
    expect(sanitizeCorrelationId('')).toBeUndefined();
    expect(sanitizeCorrelationId(5)).toBeUndefined();
  });
});
