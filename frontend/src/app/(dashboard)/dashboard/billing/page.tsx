"use client";

import { BillingTabs } from "@/features/billing/components/billing-tabs";
import { PageHeader } from "@/components/ui/page-header";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import { WorkspaceBilling } from "@/features/billing/components/workspace-billing";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";

/** Plan and billing for the active workspace. */
export default function BillingPage() {
  const { activeWorkspace, isLoading } = useActiveWorkspace();
  if (isLoading || !activeWorkspace) {
    return (
      <div className="space-y-4">
        <BillingTabs />
        <PageHeader title="Plan and billing" />
        <Card>
          <SkeletonRows rows={4} label="Loading billing" />
        </Card>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      <BillingTabs />
      <WorkspaceBilling workspaceId={activeWorkspace.id} />
    </div>
  );
}
