'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api/client';

export type BadgeFreshness = 'current' | 'aging' | 'expired';

export interface TrustBadgeState {
  domainId: string;
  domain: string;
  eligible: boolean;
  ineligibleReason: string | null;
  enabled: boolean;
  publicId: string | null;
  imageUrl: string | null;
  landingUrl: string | null;
  embedHtml: string | null;
  preview: {
    freshness: BadgeFreshness;
    grade: string | null;
    score: number | null;
    scannedAt: string;
  } | null;
  policy: { currentMaxDays: number; agingMaxDays: number };
}

const KEY = ['trust-badges'] as const;

export function useTrustBadges() {
  return useQuery({
    queryKey: KEY,
    queryFn: () => apiRequest<TrustBadgeState[]>('/trust-badges'),
  });
}

export function useSetTrustBadge() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ domainId, enabled }: { domainId: string; enabled: boolean }) =>
      apiRequest<TrustBadgeState>(`/domains/${domainId}/trust-badge`, {
        method: 'PUT',
        body: { enabled },
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData<TrustBadgeState[]>(KEY, (current) =>
        current?.map((item) => (item.domainId === updated.domainId ? updated : item)),
      );
    },
  });
}
