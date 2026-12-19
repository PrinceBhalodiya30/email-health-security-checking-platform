import { NextFunction, Request, Response } from 'express';
import { requestContextMiddleware } from './request-context.middleware';
import { getCorrelationId, getRequestId } from './request-context';

function run(header?: string | string[]) {
  const setHeader = jest.fn();
  let seen: { requestId?: string; correlationId?: string } = {};
  const next: NextFunction = () => {
    seen = { requestId: getRequestId(), correlationId: getCorrelationId() };
  };
  requestContextMiddleware(
    {
      headers: header === undefined ? {} : { 'x-request-id': header },
    } as Request,
    { setHeader } as unknown as Response,
    next,
  );
  return { setHeader, seen };
}

describe('requestContextMiddleware', () => {
  it('keeps a well-formed inbound id, echoes it and exposes it in context', () => {
    const { setHeader, seen } = run('abc-123.DEF:9');
    expect(setHeader).toHaveBeenCalledWith('X-Request-Id', 'abc-123.DEF:9');
    expect(seen).toEqual({
      requestId: 'abc-123.DEF:9',
      correlationId: 'abc-123.DEF:9',
    });
  });

  it('generates a UUID when no id is supplied', () => {
    const { setHeader, seen } = run();
    expect(seen.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(setHeader).toHaveBeenCalledWith('X-Request-Id', seen.requestId);
  });

  it.each(['bad id with spaces', 'x'.repeat(65), 'line\nbreak', '<script>'])(
    'replaces a malformed inbound id (%j)',
    (bad) => {
      const { seen } = run(bad);
      expect(seen.requestId).not.toBe(bad);
      expect(seen.requestId).toMatch(/^[0-9a-f-]{36}$/);
    },
  );

  it('is not set outside a request', () => {
    expect(getRequestId()).toBeUndefined();
  });
});
