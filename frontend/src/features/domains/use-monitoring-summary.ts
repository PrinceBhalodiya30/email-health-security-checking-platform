"use client";

import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/api/client";

export interface WorkspaceMonitoringSummary {
  monitoredDomains: number;
  activeDomains: number;
  pausedDomains: number;
  needsAttentionDomains: number;
  nextCheckAt: string | null;
  lastCheckedAt: string | null;
}

/** Workspace-wide monitoring overview (counts, next/last check) for the Protect summary card. */
export function useMonitoringSummary(
  workspaceId: string | null | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: ["monitoring-summary", workspaceId ?? ""],
    queryFn: () =>
      apiRequest<WorkspaceMonitoringSummary>(
        `/workspaces/${encodeURIComponent(workspaceId as string)}/monitoring/summary`,
      ),
    enabled: Boolean(workspaceId) && enabled,
    retry: false,
  });
}
