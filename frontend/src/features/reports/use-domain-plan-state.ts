'use client';

import { useQuery } from '@tanstack/react-query';
import type { PaginatedResponse } from '@/components/ui/pagination';
import { billingPermission } from '@/features/billing/billing-state';
import { useOrders } from '@/features/done-for-you/use-done-for-you';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { apiRequest } from '@/lib/api/client';
import { domainOrderReadiness, openOrderForDomain } from './utils/plan-panel';

export interface PlanDomainRow {
  id: string;
  name: string;
  isVerified: boolean;
}

/**
 * What the signed-in workspace already knows about a scanned domain: is it saved and verified, can
 * this user buy, and is there already an open Done for You order. Shared by the plan panel and the
 * per-finding actions so both always agree. Queries are de-duplicated by TanStack Query.
 */
export function useDomainPlanState(domainName: string) {
  const { activeWorkspace, role } = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id ?? null;
  const permission = billingPermission(role);
  const domains = useQuery({
    queryKey: ['protected-domains-list', workspaceId],
    queryFn: () => apiRequest<PaginatedResponse<PlanDomainRow>>('/domains?page=1&limit=100'),
    enabled: Boolean(workspaceId),
  });
  const readiness = domainOrderReadiness(domainName, domains.data?.items ?? []);
  const matchedDomain =
    readiness.kind === 'not-saved'
      ? null
      : (domains.data?.items ?? []).find((d) => d.id === readiness.domainId) ?? null;
  const orders = useOrders(workspaceId, permission !== 'NONE');
  const openOrder = openOrderForDomain(orders.data ?? [], domainName, matchedDomain?.id ?? null);

  return {
    workspaceId,
    role,
    permission,
    isOwner: permission === 'MANAGE',
    readiness,
    domainsLoading: Boolean(workspaceId) && domains.isLoading,
    matchedDomain,
    openOrder,
  };
}
