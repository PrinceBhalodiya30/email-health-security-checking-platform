"use client";

import { useQuery } from "@tanstack/react-query";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { SkeletonRows } from "@/components/ui/skeleton";
import type { PaginatedResponse } from "@/components/ui/pagination";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { apiRequest } from "@/lib/api/client";
import { usePricing } from "../api/pricing.api";
import { formatMoney, monthlyEstimateMinor } from "../money";
import { useEntitlements } from "../use-billing";
import { ProtectSetup } from "./protect-setup";
import {
  WorkspaceProtectionPanel,
  type PanelDomain,
} from "./workspace-protection-panel";

interface DomainRow {
  id: string;
  name: string;
  isVerified: boolean;
}

/**
 * Protected-domain management: every saved domain, which are protected, the selected count and the
 * monthly estimate. Changes go through the existing protection panel, which asks for confirmation
 * and updates the Stripe quantity through the backend (max 25 per workspace).
 */
export function ProtectedDomainsPage() {
  const { activeWorkspace } = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id ?? null;
  const { pricing } = usePricing();
  const entitlements = useEntitlements(workspaceId);
  const domains = useQuery({
    queryKey: ["protected-domains-list", workspaceId],
    queryFn: () =>
      apiRequest<PaginatedResponse<DomainRow>>("/domains?page=1&limit=100"),
    enabled: Boolean(workspaceId),
  });

  const e = entitlements.data;
  const unit = pricing.protect.unitAmountMinor;
  const quantity = e?.tier === "PROTECT" ? e.protectedDomainQuantity : 0;
  const isProtect = e?.tier === "PROTECT";

  return (
    <div className="space-y-6">
      <PageHeader
        title="Protected domains"
        description={`Choose which saved domains are monitored and billed. Protect is ${formatMoney(unit)} per protected domain per month${Number.isFinite(pricing.protect.maxDomains) ? `, up to ${pricing.protect.maxDomains} per workspace` : ""}.`}
      />
      {e && isProtect && (
        <Card>
          <p className="text-body text-on-surface">
            <span className="font-semibold">
              Monthly estimate:{" "}
              {formatMoney(monthlyEstimateMinor(unit, quantity))}
            </span>{" "}
            <span className="text-on-surface-muted">
              ({quantity} × {formatMoney(unit)}, GBP, before any applicable tax)
            </span>
          </p>
          <p className="mt-1 text-caption text-on-surface-muted">
            This is an estimate. Your invoice shows the exact amount. Adding
            domains mid-month is charged only for the days remaining; reducing
            the quantity takes effect immediately but does not give a credit for
            the current period.
          </p>
        </Card>
      )}
      {domains.isLoading || !workspaceId ? (
        <Card>
          <SkeletonRows rows={4} label="Loading domains" />
        </Card>
      ) : domains.isError ? (
        <Alert variant="error" title="Domains unavailable">
          We could not load your domains. Please try again.
        </Alert>
      ) : (
        <ProtectionBody
          loaded={Boolean(e)}
          isProtect={isProtect}
          domains={(domains.data?.items ?? []).map((d) => ({
            id: d.id,
            name: d.name,
            isVerified: d.isVerified,
          }))}
          savedTotal={domains.data?.total ?? 0}
        />
      )}
    </div>
  );
}

/**
 * Free workspaces choose domains first, then pay (ProtectSetup). Once the backend confirms Protect,
 * the management panel takes over. Unknown entitlements fall through to the panel, which shows its
 * own loading/error states.
 */
function ProtectionBody({
  loaded,
  isProtect,
  domains,
  savedTotal,
}: Readonly<{
  loaded: boolean;
  isProtect: boolean;
  domains: PanelDomain[];
  savedTotal: number;
}>) {
  return loaded && !isProtect ? (
    <ProtectSetup domains={domains} savedTotal={savedTotal} />
  ) : (
    <WorkspaceProtectionPanel domains={domains} savedTotal={savedTotal} />
  );
}
