import { NextRequest, NextResponse } from 'next/server';
import { buildCspHeader } from './lib/csp';

/**
 * Generates a per-request CSP nonce and sets the enforcing Content-Security-Policy header.
 * Route protection remains client-side + NestJS backend AuthGuard (FE-07-B Option A).
 */
export function middleware(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const cspHeader = buildCspHeader(
    nonce,
    process.env.NODE_ENV,
    process.env.NEXT_PUBLIC_API_BASE_URL,
  );

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', cspHeader);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
  response.headers.set('Content-Security-Policy', cspHeader);
  return response;
}

export const config = {
  matcher: [
    {
      source: '/((?!api|_next/static|_next/image|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
