import type { WorkspaceSummary } from './use-active-workspace';

/** The workspace the user owns for their own domains, scans and monitoring. */
export function findPersonalWorkspace(
  workspaces: readonly WorkspaceSummary[],
): WorkspaceSummary | null {
  return (
    workspaces.find((w) => w.workspaceType === 'PERSONAL' && w.role === 'OWNER') ?? null
  );
}
