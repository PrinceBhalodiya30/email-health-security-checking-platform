"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Globe } from "lucide-react";
import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { getButtonClassName } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import type { PaginatedResponse } from "@/components/ui/pagination";
import { SkeletonRows } from "@/components/ui/skeleton";
import { DmarcProtectNotice } from "@/features/billing/components/feature-gate-notices";
import { StatusPill } from "@/features/billing/components/status-pill";
import { useCurrentUser } from "@/features/auth/current-user";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { apiRequest } from "@/lib/api/client";

interface DomainRow {
  id: string;
  name: string;
  isVerified: boolean;
}

/** Fake-email protection (DMARC) hub: set up and status are per domain, so this lists domains and opens each one's tab. */
export default function DmarcHubPage() {
  const user = useCurrentUser();
  const { activeWorkspace } = useActiveWorkspace();
  // Same key/request as the overview and sidebar, so no extra network call.
  const domains = useQuery({
    queryKey: ["domains", user.id, activeWorkspace?.id ?? ""],
    queryFn: () => apiRequest<PaginatedResponse<DomainRow>>("/domains?page=1&limit=100"),
  });
  const rows = domains.data?.items ?? [];
  const totalDomains = domains.data?.total ?? rows.length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Fake-email protection"
        description="Stop scammers sending emails that look like they come from your shop. Pick a domain to turn it on or see who is sending email as you. (Technical name: DMARC.)"
      />
      <DmarcProtectNotice />
      {domains.isLoading && (
        <Card>
          <SkeletonRows rows={3} label="Loading domains" />
        </Card>
      )}
      {domains.isError && <Alert variant="error">Could not load your domains. Please try again.</Alert>}
      {domains.data && rows.length === 0 && (
        <Card>
          <EmptyState
            icon={Globe}
            title="Add a domain to turn on fake-email protection"
            description="This is set up for each domain you own."
            action={
              <Link href="/dashboard/domains" className={getButtonClassName("primary", "md")}>
                Add a domain
              </Link>
            }
          />
        </Card>
      )}
      {rows.length > 0 && (
        <Card>
          <ul className="divide-y divide-outline-subtle">
            {rows.map((d) => (
              <li key={d.id}>
                <Link
                  href={`/dashboard/domains/${d.id}?tab=dmarc`}
                  className="flex min-h-11 items-center justify-between gap-3 py-3 text-body font-medium text-on-surface hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <span className="truncate">{d.name}</span>
                  <span className="flex shrink-0 items-center gap-2.5">
                    <StatusPill tone={d.isVerified ? "success" : "warning"}>
                      {d.isVerified ? "Verified" : "Needs verification"}
                    </StatusPill>
                    <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {totalDomains > rows.length && (
        <p className="text-body-sm text-on-surface-muted">
          Showing the first {rows.length} of {totalDomains} domains. Open{" "}
          <Link href="/dashboard/domains" className="font-semibold text-primary hover:underline">
            Your domains
          </Link>{" "}
          to find the others.
        </p>
      )}
    </div>
  );
}
