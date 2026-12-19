import { runWithRequestContext } from '../../common/context/request-context';
import { buildJobPayload } from './job-payload';

describe('buildJobPayload', () => {
  const fields = { idempotencyKey: 'k-1', orderId: 'o1' };

  it('keeps caller fields and adds correlationId + requestedAt', () => {
    const now = new Date('2026-12-19T10:00:00.000Z');
    const p = buildJobPayload(fields, { now });
    expect(p).toMatchObject({ ...fields, requestedAt: now.toISOString() });
    expect(p.correlationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('inherits the correlation id from the surrounding request', () => {
    const p = runWithRequestContext(
      { requestId: 'req-7', correlationId: 'req-7' },
      () => buildJobPayload(fields),
    );
    expect(p.correlationId).toBe('req-7');
  });

  it('prefers an explicit correlation id, and ignores null', () => {
    runWithRequestContext(
      { requestId: 'req-7', correlationId: 'req-7' },
      () => {
        expect(
          buildJobPayload(fields, { correlationId: 'scan-1' }).correlationId,
        ).toBe('scan-1');
        expect(
          buildJobPayload(fields, { correlationId: null }).correlationId,
        ).toBe('req-7');
      },
    );
  });
});
