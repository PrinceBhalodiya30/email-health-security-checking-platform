import { getApiBaseUrl } from '@/lib/api/client';

export type ClientErrorKind = 'render' | 'window' | 'promise';

const MAX_REPORTS_PER_PAGE_LOAD = 5;
let sent = 0;
const seen = new Set<string>();

/**
 * Sends a browser error to the backend (POST /client-errors) so it lands in the same
 * structured logs as server errors. Best-effort: it never throws, never retries, and
 * de-duplicates / caps reports so an error loop cannot flood the API. Only the message,
 * a trimmed stack and the page path are sent: no cookies, tokens or request data.
 */
export function reportClientError(
  error: unknown,
  kind: ClientErrorKind = 'window',
): void {
  try {
    if (typeof window === 'undefined' || sent >= MAX_REPORTS_PER_PAGE_LOAD) return;
    const err = error instanceof Error ? error : new Error(String(error));
    const key = `${kind}:${err.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    sent += 1;
    void fetch(`${getApiBaseUrl()}/client-errors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({
        kind,
        message: err.message.slice(0, 500) || 'Unknown error',
        stack: err.stack?.slice(0, 4000),
        page: window.location.pathname.slice(0, 300),
      }),
    }).catch(() => undefined);
  } catch {
    // reporting must never raise a second error
  }
}
