import { TransientJobError } from './queue-error.classifier';

/**
 * Rejects with a TransientJobError when `work` does not settle in `timeoutMs`.
 *
 * The timeout does not cancel `work` (JavaScript cannot), so handlers that use
 * it must stay safe to run again while an earlier attempt may still be
 * finishing: idempotent writes and no status that a retry would misread.
 */
export async function withJobTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new TransientJobError(
              `Job ${label} timed out after ${timeoutMs}ms`,
            ),
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
