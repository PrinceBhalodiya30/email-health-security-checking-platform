export class ApiError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function getApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_BASE_URL?.trim();
  if (!configured) {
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
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  scanToken?: string;
  signal?: AbortSignal;
  skipAuthRefresh?: boolean;
}

export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = `${getApiBaseUrl()}${normalizedPath}`;
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (options.scanToken) {
    headers['X-Scan-Token'] = options.scanToken;
  }

  if (method !== 'GET') {
    const csrf = getCsrfTokenFromCookie();
    if (csrf) {
      headers['X-CSRF-Token'] = csrf;
    }
  }

  const response = await fetch(url, {
    method,
    headers,
    credentials: 'include',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
    cache: 'no-store',
  });

  if (
    response.status === 401 &&
    !options.skipAuthRefresh &&
    normalizedPath !== '/auth/refresh'
  ) {
    const refreshed = await tryRefreshSession();
    if (refreshed) {
      return apiRequest<T>(path, { ...options, skipAuthRefresh: true });
    }
  }

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let retryAfterSeconds: number | undefined;

    try {
      const errBody = (await response.json()) as {
        message?: string | string[];
        retryAfterSeconds?: number;
      };
      if (Array.isArray(errBody.message)) {
        message = errBody.message.join(', ');
      } else if (typeof errBody.message === 'string') {
        message = errBody.message;
      }
      if (typeof errBody.retryAfterSeconds === 'number') {
        retryAfterSeconds = errBody.retryAfterSeconds;
      }
    } catch {
      // Non-JSON error body
    }

    throw new ApiError(response.status, message, retryAfterSeconds);
  }

  return (await response.json()) as T;
}

async function tryRefreshSession(): Promise<boolean> {
  try {
    const csrf = getCsrfTokenFromCookie();
    const res = await fetch(`${getApiBaseUrl()}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      },
      cache: 'no-store',
    });
    return res.ok;
  } catch {
    return false;
  }
}
