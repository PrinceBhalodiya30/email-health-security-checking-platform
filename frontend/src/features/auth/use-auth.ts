'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { apiRequest } from '@/lib/api/client';
import {
  clearAllScanTokens,
  clearPendingClaimScan,
  clearPendingInvite,
} from '@/lib/auth/scan-token-store';

export interface AuthUser {
  id: string;
  email: string;
  name: string | null;
  companyName: string | null;
  platformRole: 'USER' | 'ADMIN';
  emailVerifiedAt: string | null;
}

export function useAuthSession(options: { enabled?: boolean } = {}) {
  return useQuery<AuthUser>({
    queryKey: ['auth', 'me'],
    queryFn: () => apiRequest<AuthUser>('/auth/me'),
    retry: false,
    enabled: options.enabled ?? true,
    // Session is re-validated by every API call (401 -> refresh) and on window
    // focus; avoid an extra /auth/me round trip on each navigation.
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
}

export function useLogoutMutation() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: () =>
      apiRequest<{ loggedOut: true }>('/auth/logout', {
        method: 'POST',
      }),
    onSettled: async () => {
      await queryClient.cancelQueries();
      clearPendingClaimScan();
      clearAllScanTokens();
      clearPendingInvite();
      queryClient.clear();
      router.replace('/login');
    },
  });
}
