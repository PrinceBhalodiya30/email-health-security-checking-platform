export function resolveApiOrigin(rawUrl: string | undefined): string {
  const fallback = 'http://localhost:3000';
  if (!rawUrl) {
    return fallback;
  }
  try {
    return new URL(rawUrl).origin;
  } catch {
    return fallback;
  }
}

export function buildCspHeader(
  nonce?: string,
  nodeEnv: string | undefined = process.env.NODE_ENV,
  apiBaseUrl: string | undefined = process.env.NEXT_PUBLIC_API_BASE_URL,
): string {
  const apiOrigin = resolveApiOrigin(apiBaseUrl);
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
