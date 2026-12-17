'use client';

import { WorkspaceSettingsLayout } from '@/features/workspaces/components/workspace-settings-layout';
import { PageHeader } from '@/components/ui/page-header';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { BrandingCard } from '@/features/pro/components/branding-card';
import { Alert } from '@/components/ui/alert';
import { SkeletonRows } from '@/components/ui/skeleton';
import { apiRequest } from '@/lib/api/client';

interface WorkspaceDetail {
  id: string;
  name: string;
  role: 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
}

export default function WorkspaceBrandingPage() {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const workspace = useQuery({
    queryKey: ['workspace', workspaceId],
    queryFn: () => apiRequest<WorkspaceDetail>(`/workspaces/${workspaceId}`),
  });
  const role = workspace.data?.role;
  return (
    <WorkspaceSettingsLayout>
    <div className="space-y-4">
      <PageHeader
        breadcrumbs={[
          { label: 'Clients', href: '/dashboard/clients' },
          { label: workspace.data?.name ?? 'Workspace', href: `/dashboard/workspaces/${workspaceId}/team` },
          { label: 'Branding' },
        ]}
        title="Report branding"
        description="How shared reports look to your clients."
      />
      {workspace.isLoading && <SkeletonRows rows={3} label="Loading branding" />}
      {workspace.isError && (
        <Alert variant="error">Could not load this workspace. Please try again.</Alert>
      )}
      {workspace.data && (
        <BrandingCard
          workspaceId={workspaceId}
          canEdit={role === 'OWNER' || role === 'ADMIN'}
        />
      )}
    </div>
    </WorkspaceSettingsLayout>
  );
}
