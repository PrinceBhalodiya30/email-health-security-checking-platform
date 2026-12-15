'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api/client';

export type WorkspaceRole = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';

export interface WorkspaceSummary {
  id: string;
  name: string;
  workspaceType: 'PERSONAL' | 'CLIENT';
  role: WorkspaceRole;
  isActive: boolean;
}

export interface WorkspacesListResponse {
  activeWorkspaceId: string | null;
  workspaces: WorkspaceSummary[];
}

export function useWorkspaces() {
  return useQuery({
    queryKey: ['workspaces'],
    queryFn: () => apiRequest<WorkspacesListResponse>('/workspaces'),
  });
}

/**
 * Activates a workspace. Updates the cached list optimistically so every
 * switcher reflects the choice immediately, rolls back on failure, and
 * refetches everything once settled so scoped data matches the server.
 */
export function useActivateWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (workspaceId: string) =>
      apiRequest<{ activeWorkspaceId: string }>(`/workspaces/${workspaceId}/activate`, {
        method: 'POST',
      }),
    onMutate: async (workspaceId) => {
      await queryClient.cancelQueries({ queryKey: ['workspaces'] });
      const previous = queryClient.getQueryData<WorkspacesListResponse>(['workspaces']);
      if (previous) {
        queryClient.setQueryData<WorkspacesListResponse>(['workspaces'], {
          activeWorkspaceId: workspaceId,
          workspaces: previous.workspaces.map((w) => ({ ...w, isActive: w.id === workspaceId })),
        });
      }
      return { previous };
    },
    onError: (_error, _workspaceId, context) => {
      if (context?.previous) queryClient.setQueryData(['workspaces'], context.previous);
    },
    onSettled: async () => {
      await queryClient.invalidateQueries();
    },
  });
}

export function useActiveWorkspace() {
  const query = useWorkspaces();
  const workspaces = query.data?.workspaces ?? [];
  const activeWorkspace =
    workspaces.find((w) => w.id === query.data?.activeWorkspaceId) ??
    workspaces.find((w) => w.isActive) ??
    workspaces[0] ??
    null;

  const role: WorkspaceRole | null = activeWorkspace?.role ?? null;
  const isViewer = role === 'VIEWER';
  const canManageWorkspace = role === 'OWNER' || role === 'ADMIN';
  const canEdit = role === 'OWNER' || role === 'ADMIN' || role === 'MEMBER';

  return {
    ...query,
    workspaces,
    activeWorkspace,
    role,
    isViewer,
    canManageWorkspace,
    canEdit,
  };
}
