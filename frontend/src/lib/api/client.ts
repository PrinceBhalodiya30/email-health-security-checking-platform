export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly retryAfterSeconds?: number,
    /** Machine-readable backend error code (e.g. PROTECT_REQUIRED), when supplied. */
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function getApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_BASE_URL?.trim();
  if (!configured) {
    if (process.env.NODE_ENV === 'production') {
      // Never silently talk to localhost from a production build.
      throw new Error(
        'NEXT_PUBLIC_API_BASE_URL is not set. Set it at build time to the public API base URL (for example https://api.example.com/api).',
      );
    }
    return 'http://localhost:3000/api';
  }
  let normalized = configured;
  while (normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

export function getCsrfTokenFromCookie(): string | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const match = document.cookie
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith('ehp_csrf='));
  return match ? decodeURIComponent(match.slice('ehp_csrf='.length)) : null;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown | FormData;
  scanToken?: string;
  signal?: AbortSignal;
  skipAuthRefresh?: boolean;
}

const USER_ACTIVITY_WINDOW_MS = 60_000;
let lastUserActivityAt = 0;

if (typeof window !== 'undefined') {
  let lastPointerMoveAt = 0;
  const recordUserActivity = (event: Event) => {
    if (!event.isTrusted) {
      return;
    }

    const now = Date.now();
    if (event.type === 'pointermove' && now - lastPointerMoveAt < 1000) {
      return;
    }

    lastPointerMoveAt = now;
    lastUserActivityAt = now;
  };

  for (const eventName of [
    'pointerdown',
    'pointermove',
    'keydown',
    'touchstart',
    'wheel',
  ]) {
    window.addEventListener(eventName, recordUserActivity, { passive: true });
  }
}

function hasRecentUserActivity(): boolean {
  return Date.now() - lastUserActivityAt < USER_ACTIVITY_WINDOW_MS;
}

export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  let response = await sendApiRequest(path, options);
  const refreshedResponse = await retryAfterAuthRefresh(
    response,
    path,
    options,
  );
  if (refreshedResponse) {
    response = refreshedResponse;
  }

  if (!response.ok) {
    throw await createApiError(response);
  }

  return (await response.json()) as T;
}

/** Pulls a safe filename out of a Content-Disposition header, if present. */
export function parseDownloadFileName(
  header: string | null,
  fallback: string,
): string {
  const match = header?.match(/filename="?([^";]+)"?/i);
  const name = match?.[1]?.trim();
  if (!name || /[\\/]/.test(name)) {
    return fallback;
  }
  return name;
}

/**
 * Downloads a binary response (PDF, CSV...) through the same credentialed,
 * auto-refreshing request path as apiRequest, then hands it to the browser.
 */
export async function apiDownload(
  path: string,
  fallbackFileName: string,
  options: Pick<RequestOptions, 'scanToken' | 'signal'> = {},
): Promise<void> {
  let response = await sendApiRequest(path, options);
  const refreshed = await retryAfterAuthRefresh(response, path, options);
  if (refreshed) {
    response = refreshed;
  }
  if (!response.ok) {
    throw await createApiError(response);
  }

  const fileName = parseDownloadFileName(
    response.headers.get('Content-Disposition'),
    fallbackFileName,
  );
  const url = URL.createObjectURL(await response.blob());
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

function buildRequestHeaders(
  options: RequestOptions,
  method: NonNullable<RequestOptions['method']>,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (options.body !== undefined && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  if (options.scanToken) {
    headers['X-Scan-Token'] = options.scanToken;
  }

  if (hasRecentUserActivity()) {
    headers['X-User-Activity'] = 'true';
  }

  if (method !== 'GET') {
    const csrf = getCsrfTokenFromCookie();
    if (csrf) {
      headers['X-CSRF-Token'] = csrf;
    }
  }

  return headers;
}

async function sendApiRequest(
  path: string,
  options: RequestOptions,
): Promise<Response> {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const method = options.method ?? 'GET';

  return fetch(`${getApiBaseUrl()}${normalizedPath}`, {
    method,
    headers: buildRequestHeaders(options, method),
    credentials: 'include',
    body:
      options.body instanceof FormData
        ? options.body
        : options.body !== undefined
          ? JSON.stringify(options.body)
          : undefined,
    signal: options.signal,
    cache: 'no-store',
  });
}

async function retryAfterAuthRefresh(
  response: Response,
  path: string,
  options: RequestOptions,
): Promise<Response | null> {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (
    response.status !== 401 ||
    options.skipAuthRefresh ||
    normalizedPath === '/auth/refresh'
  ) {
    return null;
  }

  const refreshed = await tryRefreshSession(hasRecentUserActivity());
  if (!refreshed) {
    return null;
  }

  return sendApiRequest(path, { ...options, skipAuthRefresh: true });
}

async function createApiError(response: Response): Promise<ApiError> {
  let message = `Request failed (${response.status})`;
  let retryAfterSeconds: number | undefined;
  let code: string | undefined;

  try {
    const errBody = (await response.json()) as {
      message?: string | string[];
      retryAfterSeconds?: number;
      code?: string;
    };
    if (Array.isArray(errBody.message)) {
      message = errBody.message.join(', ');
    } else if (typeof errBody.message === 'string') {
      message = errBody.message;
    }
    if (typeof errBody.retryAfterSeconds === 'number') {
      retryAfterSeconds = errBody.retryAfterSeconds;
    }
    if (typeof errBody.code === 'string') {
      code = errBody.code;
    }
  } catch {
    // Non-JSON error body
  }

  return new ApiError(response.status, message, retryAfterSeconds, code);
}

let refreshInFlight: Promise<boolean> | null = null;

async function tryRefreshSession(recordActivity: boolean): Promise<boolean> {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  refreshInFlight = (async () => {
    try {
      const csrf = getCsrfTokenFromCookie();
      const res = await fetch(`${getApiBaseUrl()}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          ...(recordActivity ? { 'X-User-Activity': 'true' } : {}),
          ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        },
        cache: 'no-store',
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}
