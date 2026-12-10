'use client';

import { useQuery } from '@tanstack/react-query';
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
