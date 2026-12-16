"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect } from "react";
import { BillingTabs } from "@/features/billing/components/billing-tabs";
import { PageHeader } from "@/components/ui/page-header";
import { SkeletonRows } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import { WorkspaceBilling } from "@/features/billing/components/workspace-billing";
import {
  useActivateWorkspace,
  useActiveWorkspace,
} from "@/features/workspaces/use-active-workspace";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The single Billing page. `?workspace=<id>` (used by Stripe return links) selects the workspace;
 * if the user belongs to it and it is not active yet, it becomes active so every tab and the
 * sidebar agree on workspace context. Unknown or foreign ids are ignored (backend still enforces).
 */
function BillingContent() {
  const { activeWorkspace, workspaces, isLoading } = useActiveWorkspace();
  const activate = useActivateWorkspace();
  const requestedId = useSearchParams().get("workspace");
  const requested =
    requestedId && UUID.test(requestedId)
      ? workspaces.find((w) => w.id === requestedId)
      : undefined;
  const target = requested ?? activeWorkspace;
  const needsSwitch = Boolean(requested && activeWorkspace && requested.id !== activeWorkspace.id);

  useEffect(() => {
    if (needsSwitch && requested && !activate.isPending) activate.mutate(requested.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsSwitch, requested?.id]);

  if (isLoading || !target) {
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
      <WorkspaceBilling workspaceId={target.id} />
    </div>
  );
}

/** Plan and billing for the active workspace. */
export default function BillingPage() {
  return (
    <Suspense fallback={null}>
      <BillingContent />
    </Suspense>
  );
}
