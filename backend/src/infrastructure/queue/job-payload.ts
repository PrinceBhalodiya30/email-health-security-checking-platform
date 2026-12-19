import { randomUUID } from 'node:crypto';
import { getCorrelationId } from '../../common/context/request-context';
import { BaseJobPayload } from './queue.types';

export interface BuildJobPayloadOptions {
  /** Overrides the inherited correlation id (e.g. an id already stored on the entity). */
  correlationId?: string | null;
  /** Clock for `requestedAt`; defaults to now. */
  now?: Date;
}

/**
 * Builds a job payload with the standard {@link BaseJobPayload} fields.
 *
 * `correlationId` is taken, in order, from the explicit option, from the
 * request/job context (so a job enqueued while serving an HTTP request, or
 * from inside another job, inherits that chain's id), or else a new UUID.
 * Callers supply `idempotencyKey` and their own fields.
 */
export function buildJobPayload<T extends { idempotencyKey: string }>(
  fields: T,
  options: BuildJobPayloadOptions = {},
): BaseJobPayload & T {
  return {
    ...fields,
    correlationId: options.correlationId ?? getCorrelationId() ?? randomUUID(),
    requestedAt: (options.now ?? new Date()).toISOString(),
  };
}
