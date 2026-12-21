export function resolveApiOrigin(
  rawUrl: string | undefined,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): string {
  const fallback = 'http://localhost:3000';
  try {
    if (rawUrl) return new URL(rawUrl).origin;
  } catch {
    // handled below
  }
  // Never ship a localhost origin in a production CSP: fail loudly instead.
  if (nodeEnv === 'production') {
    throw new Error(
      'NEXT_PUBLIC_API_BASE_URL is missing or not a valid URL; refusing to build a production CSP with a localhost fallback.',
    );
  }
  return fallback;
}

export function buildCspHeader(
  nonce?: string,
  nodeEnv: string | undefined = process.env.NODE_ENV,
  apiBaseUrl: string | undefined = process.env.NEXT_PUBLIC_API_BASE_URL,
): string {
  const apiOrigin = resolveApiOrigin(apiBaseUrl, nodeEnv);
  const scriptSrc = [
    "'self'",
    ...(nonce ? [`'nonce-${nonce}'`, "'strict-dynamic'"] : []),
    ...(nodeEnv !== 'production' ? ["'unsafe-eval'"] : []),
    'https://challenges.cloudflare.com',
  ].join(' ');

  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "frame-src https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: ${apiOrigin}`,
    "font-src 'self' data:",
    `connect-src 'self' ${apiOrigin} https://challenges.cloudflare.com`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}
