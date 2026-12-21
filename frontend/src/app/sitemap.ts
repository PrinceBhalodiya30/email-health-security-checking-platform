import type { MetadataRoute } from 'next';
import { getSiteUrl } from '@/lib/site-url';

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = getSiteUrl();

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
    {
      url: `${baseUrl}/pricing`,
      changeFrequency: 'weekly',
      priority: 0.8,
    },
    {
      url: `${baseUrl}/done-for-you`,
      changeFrequency: 'weekly',
      priority: 0.8,
    },
    {
      url: `${baseUrl}/tools/email-header-analyzer`,
      changeFrequency: 'monthly',
      priority: 0.7,
    },
    {
      url: `${baseUrl}/tools/record-generators`,
      changeFrequency: 'monthly',
      priority: 0.7,
    },
    ...(['about', 'contact', 'privacy', 'terms', 'cookies'] as const).map((path) => ({
      url: `${baseUrl}/${path}`,
      changeFrequency: 'yearly' as const,
      priority: 0.3,
    })),
  ];
}
