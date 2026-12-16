import { apiRequest } from '@/lib/api/client';
import { findPersonalWorkspace } from './personal-workspace';
import type { WorkspacesListResponse } from './use-active-workspace';

/**
 * Claiming a scan is an explicit "this scan is mine" action and needs a
 * workspace the user can operate in. When the active workspace is read-only
 * (VIEWER), move them to their own PERSONAL workspace first. Returns true when
 * the active workspace was changed.
 */
export async function switchToPersonalIfReadOnly(): Promise<boolean> {
  const list = await apiRequest<WorkspacesListResponse>('/workspaces');
  const active = list.workspaces.find((w) => w.id === list.activeWorkspaceId);
  if (active?.role !== 'VIEWER') return false;
  const personal = findPersonalWorkspace(list.workspaces);
  if (!personal) return false;
  await apiRequest(`/workspaces/${personal.id}/activate`, { method: 'POST' });
  return true;
}
