'use client';

import { ArrowRightLeft } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { findPersonalWorkspace } from '../personal-workspace';
import { useActivateWorkspace, useActiveWorkspace } from '../use-active-workspace';

/**
 * Shown only while the active workspace is read-only (VIEWER). Names the
 * workspace being viewed and offers a one-click switch to the user's own
 * PERSONAL workspace, where they can add domains, link scans and enable
 * monitoring. `banner` is the app-wide notice; `inline` is the in-page hint
 * for places whose write actions are hidden for viewers.
 */
export function ViewerWorkspaceNotice({
  variant = 'banner',
  hint,
}: Readonly<{
  variant?: 'banner' | 'inline';
  /** What the user cannot do here, e.g. "add domains". */
  hint?: string;
}>) {
  const { isViewer, activeWorkspace, workspaces } = useActiveWorkspace();
  const activate = useActivateWorkspace();
  if (!isViewer || !activeWorkspace) return null;

  const personal = findPersonalWorkspace(workspaces);
  const name = activeWorkspace.name;

  return (
    <Alert
      variant="info"
      title={`Viewing ${name} (Read-only)`}
      className={variant === 'inline' ? undefined : 'border-outline-subtle'}
      action={
        personal ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={activate.isPending}
            onClick={() => activate.mutate(personal.id)}
          >
            <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
            Switch to Personal workspace
          </Button>
        ) : undefined
      }
    >
      {variant === 'inline' && hint
        ? `You have view-only access to ${name}, so you cannot ${hint} here. ${
            personal
              ? 'Switch to your Personal workspace to manage your own domains.'
              : ''
          }`
        : 'You can look but not change anything here. Your own domains, scans and monitoring live in your Personal workspace.'}
      {activate.isError && (
        <span role="alert" className="mt-1 block text-error">
          Could not switch workspace. Please try again.
        </span>
      )}
    </Alert>
  );
}
