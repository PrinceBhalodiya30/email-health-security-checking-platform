'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Eye } from 'lucide-react';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { apiRequest } from '@/lib/api/client';
import { Select } from '@/components/ui/field';

/**
 * Top-bar client switcher. Activating a workspace invalidates every query so
 * domains, scans, alerts and metrics are refetched for the chosen client only.
 */
export function WorkspaceSwitcher() {
  const queryClient = useQueryClient();
  const { data, isViewer } = useActiveWorkspace();
  const activate = useMutation({
    mutationFn: (workspaceId: string) =>
      apiRequest<{ activeWorkspaceId: string }>(
        `/workspaces/${workspaceId}/activate`,
        { method: 'POST' },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
    },
  });

  if (!data || data.workspaces.length === 0) return null;

  return (
    <div className="flex min-w-0 items-center gap-3">
      <label
        htmlFor="workspace-switcher"
        className="hidden text-caption font-semibold uppercase text-on-surface-muted sm:block"
      >
        Client
      </label>
      <Select
        id="workspace-switcher"
        aria-label="Switch client workspace"
        value={data.activeWorkspaceId ?? ''}
        disabled={activate.isPending}
        onChange={(event) => activate.mutate(event.target.value)}
        className="h-10 min-w-0 max-w-[16rem] flex-1 rounded-lg border border-outline bg-surface px-3 text-body-sm font-medium text-on-surface sm:flex-none"
      >
        {data.workspaces.map((workspace) => (
          <option key={workspace.id} value={workspace.id}>
            {workspace.workspaceType === 'PERSONAL' && data.workspaces.length > 1
              ? `${workspace.name} (Personal)`
              : workspace.name}
          </option>
        ))}
      </Select>
      {isViewer && (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-muted px-2.5 py-0.5 text-caption font-semibold text-on-surface-muted">
          <Eye className="h-3 w-3" aria-hidden="true" />
          View-only
        </span>
      )}
      {activate.isError && (
        <span role="alert" className="text-caption text-error">
          Could not switch.
        </span>
      )}
    </div>
  );
}
