import path from 'node:path';
import type { NextConfig } from 'next';
import { buildCspHeader } from './src/lib/csp';

export { buildCspHeader };

export function buildSecurityHeaders(
  nodeEnv: string | undefined = process.env.NODE_ENV,
  _apiBaseUrl: string | undefined = process.env.NEXT_PUBLIC_API_BASE_URL,
) {
  const headers = [
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'X-Frame-Options', value: 'DENY' },
    {
      key: 'Permissions-Policy',
      value: 'camera=(), microphone=(), geolocation=()',
    },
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
