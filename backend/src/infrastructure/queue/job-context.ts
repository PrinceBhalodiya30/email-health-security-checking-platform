import { runWithRequestContext } from '../../common/context/request-context';

/** The subset of a BullMQ `Job` the context needs. */
export interface JobLike {
  id?: string | number | null;
  queueName?: string;
  attemptsMade?: number;
  data?: unknown;
}

const MAX_ID_LENGTH = 128;

/** Keeps ids log- and column-safe; `undefined` when there is nothing usable. */
export function sanitizeCorrelationId(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  return value.slice(0, MAX_ID_LENGTH).replace(/[^A-Za-z0-9._:-]/g, '_');
}

/**
 * Runs `fn` inside the request/job context for a BullMQ job, so every log line
 * and every `audit_logs` row written while handling it carries the job's
 * `correlationId` (as `requestId` / `correlationId`) plus `jobId`, `queue` and
 * `attempt`. The `correlationId` comes from the payload, so it is the id of the
 * HTTP request that enqueued the job when there was one.
 */
export function runWithJobContext<T>(job: JobLike, fn: () => T): T {
  const data = job.data as { correlationId?: unknown } | undefined;
  const jobId = job.id === undefined || job.id === null ? '' : String(job.id);
  const correlationId =
    sanitizeCorrelationId(data?.correlationId) ?? `job-${jobId || 'unknown'}`;
  return runWithRequestContext(
    {
      requestId: correlationId,
      correlationId,
      ...(jobId ? { jobId } : {}),
      ...(job.queueName ? { queue: job.queueName } : {}),
      attempt: (job.attemptsMade ?? 0) + 1,
    },
    fn,
  );
}
