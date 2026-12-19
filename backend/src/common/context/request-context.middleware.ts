import { NextFunction, Request, Response } from 'express';
import { resolveRequestId, runWithRequestContext } from './request-context';

export const REQUEST_ID_HEADER = 'x-request-id';

/** Inbound provider callbacks; audit rows written there are actor_type WEBHOOK. */
const WEBHOOK_PATH = /^\/api\/(webhooks|dmarc-inbound)(\/|\?|$)/;

/**
 * Express middleware: assigns the request id (keeping a well-formed inbound
 * `x-request-id`, otherwise generating a UUID), echoes it in the response
 * header and runs the rest of the request inside the async context.
 *
 * Mount it before body parsers and helmet. It never reads the request body,
 * so the Stripe raw-body and Postmark JSON parsers are unaffected.
 */
export function requestContextMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const requestId = resolveRequestId(req.headers[REQUEST_ID_HEADER]);
  res.setHeader('X-Request-Id', requestId);
  const webhook = WEBHOOK_PATH.test(req.originalUrl ?? req.url ?? '');
  runWithRequestContext(
    { requestId, correlationId: requestId, ...(webhook ? { webhook } : {}) },
    next,
  );
}
