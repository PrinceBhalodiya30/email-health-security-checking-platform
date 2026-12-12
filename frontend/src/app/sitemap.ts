import type { MetadataRoute } from 'next';

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl =
    process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ||
    'http://localhost:3001';

  return [
    {
      url: `${baseUrl}/`,
      changeFrequency: 'weekly',
      priority: 1,
    },
    {
      url: `${baseUrl}/how-scoring-works`,
      changeFrequency: 'monthly',
      priority: 0.7,
    },
    ...(['privacy', 'terms', 'cookies'] as const).map((path) => ({
      url: `${baseUrl}/${path}`,
      changeFrequency: 'yearly' as const,
      priority: 0.3,
    })),
  ];
}
