/**
 * Public site origin used by robots.txt and the sitemap. Falls back to localhost only outside
 * production; a production build without NEXT_PUBLIC_APP_URL fails loudly instead of publishing
 * localhost URLs to search engines.
 */
export function getSiteUrl(): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'NEXT_PUBLIC_APP_URL is not set. Set it at build time to the public site origin (for example https://app.example.com).',
    );
  }
  return 'http://localhost:3001';
}
