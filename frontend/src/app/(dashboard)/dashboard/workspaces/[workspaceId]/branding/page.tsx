'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { BrandingCard } from '@/features/pro/components/branding-card';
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
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <div className="flex items-center justify-between">
        <h1 className="text-[20px] font-semibold text-on-surface">
          {workspace.data?.name ?? 'Workspace'} · Branding
        </h1>
        <Link
          href={`/dashboard/workspaces/${workspaceId}/team`}
          className="text-[13px] text-primary hover:underline"
        >
          Team
        </Link>
      </div>
      <BrandingCard
        workspaceId={workspaceId}
        canEdit={role === 'OWNER' || role === 'ADMIN'}
      />
    </div>
  );
}
