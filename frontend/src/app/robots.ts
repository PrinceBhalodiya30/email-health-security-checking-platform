import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  const baseUrl =
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ||
    'http://localhost:3001';

  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/how-scoring-works'],
        disallow: ['/dashboard', '/admin', '/scans/'],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}
