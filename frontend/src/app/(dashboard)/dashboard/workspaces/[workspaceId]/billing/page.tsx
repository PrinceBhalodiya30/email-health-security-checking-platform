'use client';

import { WorkspaceSettingsLayout } from '@/features/workspaces/components/workspace-settings-layout';
import { WorkspaceBilling } from '@/features/billing/components/workspace-billing';

export default function WorkspaceBillingPage() {
  return (
    <WorkspaceSettingsLayout>
      <WorkspaceBilling />
    </WorkspaceSettingsLayout>
  );
}
