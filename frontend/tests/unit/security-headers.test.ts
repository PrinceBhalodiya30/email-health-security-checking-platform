import { buildCspHeader, buildSecurityHeaders } from '../../next.config';

describe('Item 3: Frontend Next.js security headers', () => {
  it('omits HSTS in development and builds nonce-based enforcing CSP with API origin', () => {
    const headers = buildSecurityHeaders(
      'development',
      'https://api.example.com/api',
    );
    const map = new Map(headers.map((h) => [h.key, h.value]));

    expect(map.get('X-Content-Type-Options')).toBe('nosniff');
    expect(map.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(map.get('X-Frame-Options')).toBe('DENY');
    expect(map.get('Permissions-Policy')).toBe(
      'camera=(), microphone=(), geolocation=()',
    );
    expect(map.get('Strict-Transport-Security')).toBeUndefined();

    const csp = buildCspHeader(
      'test-nonce-123',
      'production',
      'https://api.example.com/api',
    );
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self' 'nonce-test-nonce-123' 'strict-dynamic' https://challenges.cloudflare.com");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain("connect-src 'self' https://api.example.com https://challenges.cloudflare.com");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('includes HSTS max-age=15552000 (no includeSubDomains/preload) in production', () => {
    const headers = buildSecurityHeaders(
      'production',
      'https://api.example.com/api',
    );
    const map = new Map(headers.map((h) => [h.key, h.value]));

    expect(map.get('Strict-Transport-Security')).toBe('max-age=15552000');
  });
});
