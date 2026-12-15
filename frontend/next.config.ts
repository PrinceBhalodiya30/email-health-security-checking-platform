import path from 'node:path';
import type { NextConfig } from 'next';

function resolveApiOrigin(rawUrl: string | undefined): string {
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

export function buildSecurityHeaders(
  nodeEnv: string | undefined = process.env.NODE_ENV,
  apiBaseUrl: string | undefined = process.env.NEXT_PUBLIC_API_BASE_URL,
) {
  const apiOrigin = resolveApiOrigin(apiBaseUrl);
  const cspReportOnly = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com",
    "frame-src https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: ${apiOrigin}`,
    "font-src 'self' data:",
    `connect-src 'self' ${apiOrigin} https://challenges.cloudflare.com`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');

  const headers = [
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'X-Frame-Options', value: 'DENY' },
    {
      key: 'Permissions-Policy',
      value: 'camera=(), microphone=(), geolocation=()',
    },
    { key: 'Content-Security-Policy-Report-Only', value: cspReportOnly },
  ];

  if (nodeEnv === 'production') {
    headers.push({
      key: 'Strict-Transport-Security',
      value: 'max-age=15552000',
    });
  }

  return headers;
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The repository root also has a package-lock.json; pin tracing to this app
  // so Next.js stops inferring the wrong workspace root.
  outputFileTracingRoot: path.join(__dirname),
  // Lets verification builds avoid clobbering a running `next dev` (.next).
  distDir: process.env.NEXT_DIST_DIR || '.next',
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: buildSecurityHeaders(),
      },
    ];
  },
};

export default nextConfig;
