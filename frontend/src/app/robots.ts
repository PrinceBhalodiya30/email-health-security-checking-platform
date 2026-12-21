import type { MetadataRoute } from 'next';
import { getSiteUrl } from '@/lib/site-url';

export default function robots(): MetadataRoute.Robots {
  const baseUrl = getSiteUrl();

  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/how-scoring-works'],
        disallow: [
          '/dashboard',
          '/admin',
          '/scans/',
          '/r/',
          '/shared/',
          '/trust/',
          '/invite',
          '/login',
        ],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}
