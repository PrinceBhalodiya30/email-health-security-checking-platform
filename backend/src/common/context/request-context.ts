import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/**
 * Per-request / per-job context carried through async calls so logs, audit
 * rows and queue payloads can share one identifier without threading `req`
 * through every service.
 *
 * - `requestId`: identifies one HTTP request (or, in the worker, the job run's
 *   originating request when known).
 * - `correlationId`: identifies the whole chain of work. For an HTTP request it
 *   equals `requestId`; jobs enqueued from the request inherit it, so worker
 *   logs and worker-written audit rows can be tied back to the request.
 */
export interface RequestContextStore {
  requestId: string;
  correlationId: string;
  /** Set by the worker job wrapper; undefined for HTTP requests. */
  jobId?: string;
  queue?: string;
  /** 1-based attempt number of the running job. */
  attempt?: number;
  /** True for unauthenticated inbound provider calls (Stripe, Postmark, ...). */
  webhook?: boolean;
}

const storage = new AsyncLocalStorage<RequestContextStore>();

/** Accepted inbound / propagated id format (matches the audit helper's rule). */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

/** Returns `value` when it is a safe id, otherwise a fresh UUID. */
export function resolveRequestId(value: unknown): string {
  const raw: unknown = Array.isArray(value) ? (value as unknown[])[0] : value;
  return typeof raw === 'string' && REQUEST_ID_PATTERN.test(raw)
    ? raw
    : randomUUID();
}

export function runWithRequestContext<T>(
  store: RequestContextStore,
  fn: () => T,
): T {
  return storage.run(store, fn);
}

export function getRequestContext(): RequestContextStore | undefined {
  return storage.getStore();
}

export function getRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}

export function getCorrelationId(): string | undefined {
  return storage.getStore()?.correlationId;
}
