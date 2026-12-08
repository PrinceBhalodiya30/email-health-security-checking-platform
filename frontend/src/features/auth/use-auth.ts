'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { apiRequest } from '@/lib/api/client';
import {
  clearPendingClaimScan,
  clearPendingInvite,
} from '@/lib/auth/scan-token-store';

export interface AuthMembership {
  organisationId: string;
  organisationName: string;
  role: 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
}

export interface AuthUser {
  id: string;
  email: string;
  name: string | null;
  companyName: string | null;
  platformRole: 'USER' | 'ADMIN';
  activeOrganisationId: string | null;
  defaultOrganisationId: string | null;
  emailVerifiedAt: string | null;
  memberships?: AuthMembership[];
}

export function resolveActiveOrgId(user?: AuthUser | null): string {
  return (
    user?.activeOrganisationId ??
    user?.defaultOrganisationId ??
    user?.memberships?.[0]?.organisationId ??
    ''
  );
}

export function useAuthSession() {
  return useQuery<AuthUser>({
    queryKey: ['auth', 'me'],
    queryFn: () => apiRequest<AuthUser>('/auth/me'),
    retry: false,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });
}

export function useSwitchOrganisationMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (orgId: string) =>
      apiRequest<{ activeOrganisationId: string; role: string }>(
        `/organisations/${orgId}/switch`,
        { method: 'POST' },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries();
    },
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
