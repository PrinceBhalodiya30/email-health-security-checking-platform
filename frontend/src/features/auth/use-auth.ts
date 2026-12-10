'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { apiRequest } from '@/lib/api/client';
import {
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
    staleTime: 0,
    refetchOnMount: 'always',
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
        skipAuthRefresh: true,
      }),
    onSettled: async () => {
      await queryClient.cancelQueries();
      clearPendingClaimScan();
      clearPendingInvite();
      queryClient.clear();
      router.replace('/login');
    },
  });
}
