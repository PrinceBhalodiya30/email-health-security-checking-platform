"use client";

import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { RowMenu, ScoreCell } from '@/components/ui/table-cells';
import { ScoreSparkline } from '@/features/domains/score-sparkline';
import { PageHeader } from '@/components/ui/page-header';
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Globe, Plus, Radar, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { SavedViewsBar } from "@/features/domains/saved-views-bar";
import { DomainFilterBar } from "@/features/domains/domain-filter-bar";
import {
  averageDomainScore,
  filterAndSortDomains,
  DEFAULT_DOMAIN_FILTERS,
} from "@/features/domains/domain-list-utils";
import { useDomainFilters } from "@/features/domains/use-domain-filters";
import { LIST_POLL_MS, LIVE_QUERY_OPTIONS } from "@/features/live/polling";
import { useCurrentUser } from '@/features/auth/current-user';
import { StatusBadge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { Button, getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ViewerWorkspaceNotice } from "@/features/workspaces/components/viewer-workspace-notice";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Pagination, PaginatedResponse } from "@/components/ui/pagination";
import { useCreateUserScanMutation } from "@/features/scanner/hooks/use-public-scan";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { apiRequest } from "@/lib/api/client";
import { Input } from '@/components/ui/field';

interface ManagedDomain {
  id: string;
  organisationId: string;
  name: string;
  enteredDomain?: string;
  status?: string;
  verificationStatus?: string;
  isVerified: boolean;
  verifiedAt: string | null;
  dnsProvider: string | null;
  mailProvider: string | null;
  currentScore: number | null;
  currentGrade: string | null;
  scoreTrend: Array<{
    score: number;
    grade: string | null;
    scannedAt: string;
  }>;
  dmarcPolicy: string | null;
  urgentFixes: number;
  unreadAlerts: number;
  createdAt: string;
}

function formatVerificationLabel(dom: ManagedDomain): {
  badge: string;
  text: string;
} {
  if (dom.isVerified) {
    return { badge: "PASS", text: "Verified" };
  }
  switch (dom.verificationStatus) {
    case "EXPIRED":
      return { badge: "FAIL", text: "Challenge Expired" };
    case "FAILED":
      return { badge: "FAIL", text: "Verification Failed" };
    case "TEMPORARILY_UNAVAILABLE":
      return { badge: "WARN", text: "Temporarily Unavailable" };
    default:
      return { badge: "WARN", text: "Pending Verification" };
  }
}

const HOSTED_ADDRESS_ERROR_PREFIX = "This looks like a hosted address.";

function DomainsListContent({ userId }: Readonly<{ userId: string }>) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [domainInput, setDomainInput] = useState("");
  const [domainFieldError, setDomainFieldError] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  // The domain just added, so we can point to the next step (confirm ownership).
  const [justAdded, setJustAdded] = useState<{ id: string; name: string } | null>(null);
  const [pendingRemoveDomain, setPendingRemoveDomain] = useState<{
    id: string;
    name: string;
  } | null>(null);

  useEffect(() => {
    if (!successMsg) return;
    const timer = setTimeout(() => setSuccessMsg(null), 4000);
    return () => clearTimeout(timer);
  }, [successMsg]);
  const { canEdit, canManageWorkspace, activeWorkspace } = useActiveWorkspace();
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const orgScanMutation = useCreateUserScanMutation(userId);

  const domainsQuery = useQuery({
    queryKey: ["domains", userId, activeWorkspace?.id ?? "", page, limit],
    queryFn: () =>
      apiRequest<PaginatedResponse<ManagedDomain> & { maxDomains?: number }>(
        `/domains?page=${page}&limit=${limit}`,
      ),
    // Verification / monitoring / score status refresh while the tab is visible.
    refetchInterval: LIST_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });
  const [filters, setFilters] = useDomainFilters();

  const addMutation = useMutation({
    mutationFn: () =>
      apiRequest<ManagedDomain>("/domains", {
        method: "POST",
        body: {
          domain: domainInput.trim(),
        },
      }),
    onMutate: () => {
      setErrorMsg(null);
      setSuccessMsg(null);
      setDomainFieldError(null);
    },
    onSuccess: (addedDomain) => {
      setErrorMsg(null);
      setDomainFieldError(null);
      setSuccessMsg(
        addedDomain.enteredDomain &&
          addedDomain.enteredDomain !== addedDomain.name
          ? `You entered ${addedDomain.enteredDomain}. We added ${addedDomain.name}, because email security is set for the main domain.`
          : null,
      );
      setDomainInput("");
      setPage(1);
      setJustAdded(addedDomain.isVerified ? null : { id: addedDomain.id, name: addedDomain.name });
      void queryClient.invalidateQueries({ queryKey: ["domains", userId] });
    },
    onError: (err: unknown) => {
      setSuccessMsg(null);
      if (
        err instanceof Error &&
        err.message.startsWith(HOSTED_ADDRESS_ERROR_PREFIX)
      ) {
        setErrorMsg(null);
        setDomainFieldError(err.message);
        return;
      }
      setDomainFieldError(null);
      setErrorMsg(err instanceof Error ? err.message : "Unable to add domain.");
    },
  });

  const removeMutation = useMutation({
    mutationFn: (domainId: string) =>
      apiRequest(`/domains/${domainId}`, {
        method: "DELETE",
      }),
    onMutate: () => {
      setErrorMsg(null);
      setSuccessMsg(null);
    },
    onSuccess: () => {
      setPendingRemoveDomain(null);
      setErrorMsg(null);
      setSuccessMsg("Domain removed.");
      setPage(1);
      void queryClient.invalidateQueries({ queryKey: ["domains", userId] });
    },
    onError: (err: unknown) => {
      setPendingRemoveDomain(null);
      setSuccessMsg(null);
      setErrorMsg(
        err instanceof Error ? err.message : "Unable to remove domain.",
      );
    },
  });

  const domains = useMemo(
    () => domainsQuery.data?.items ?? [],
    [domainsQuery.data],
  );
  const verifiedCount = domains.filter((domain) => domain.isVerified).length;
  const { average: averageScore } = averageDomainScore(domains);
  const visibleDomains = useMemo(
    () => filterAndSortDomains(domains, filters),
    [domains, filters],
  );
  const maxDomains = domainsQuery.data?.maxDomains;
  const totalDomains = domainsQuery.data?.total ?? domains.length;
  const atDomainLimit =
    typeof maxDomains === "number" && maxDomains > 0 && totalDomains >= maxDomains;
  // KPI sums and filters only see the fetched page, so say so rather than imply they are global.
  const isTruncated = totalDomains > domains.length;
  const pageScopeNote = isTruncated ? " (this page)" : "";
  const urgentFixCount = domains.reduce(
    (total, domain) => total + (domain.urgentFixes ?? 0),
    0,
  );
  const unreadAlertCount = domains.reduce(
    (total, domain) => total + (domain.unreadAlerts ?? 0),
    0,
  );

  const startScan = async (name: string) => {
    setErrorMsg(null);
    try {
      const res = await orgScanMutation.mutateAsync(name);
      router.push(`/dashboard/scans/${res.scanId}/progress`);
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : "Unable to start scan.",
      );
    }
  };

  const clearFiltersButton = (
    <button
      type="button"
      onClick={() => setFilters(DEFAULT_DOMAIN_FILTERS)}
      className="text-body-sm font-medium text-primary hover:underline"
    >
      Clear search and filters
    </button>
  );
  const noDomainsYet = domains.length === 0;
  const addDomainHint =
    "Add your storefront domain above, then confirm you own it (a short record added at your domain provider) to unlock the fix tools. Protect adds ongoing monitoring.";

  const domainColumns: DataTableColumn<ManagedDomain>[] = [
    {
      id: 'domain',
      header: 'Domain',
      primary: true,
      className: 'min-w-[11rem]',
      cell: (dom) => {
        const providers = [dom.dnsProvider, dom.mailProvider].filter(Boolean).join(' · ');
        return (
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-mono font-semibold text-on-surface">
              <Globe className="h-4 w-4 shrink-0 text-on-surface-muted" aria-hidden="true" />
              <span className="break-all">{dom.name}</span>
            </div>
            {providers && (
              <p className="mt-0.5 break-words pl-6 text-caption font-normal text-on-surface-muted">{providers}</p>
            )}
          </div>
        );
      },
    },
    {
      id: 'ownership',
      header: 'Domain confirmed',
      cell: (dom) => {
        const verification = formatVerificationLabel(dom);
        return (
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={verification.badge} />
            <span className="text-caption text-on-surface-subtle">{verification.text}</span>
          </div>
        );
      },
    },
    {
      id: 'score',
      header: 'Score / Grade',
      cell: (dom) => <ScoreCell score={dom.currentScore} grade={dom.currentGrade} />,
    },
    { id: 'trend', header: 'Trend', cell: (dom) => <ScoreSparkline scores={(dom.scoreTrend ?? []).map((p) => p.score)} /> },
    {
      id: 'dmarc',
      header: 'Fake-email policy',
      className: 'font-mono text-caption capitalize text-on-surface',
      cell: (dom) => dom.dmarcPolicy,
    },
    {
      id: 'issues',
      header: 'Open Issues',
      cell: (dom) => (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption tabular-nums">
          <span className={(dom.urgentFixes ?? 0) > 0 ? 'font-semibold text-error' : 'text-on-surface-muted'}>
            {dom.urgentFixes ?? 0} urgent
          </span>
          <span className={(dom.unreadAlerts ?? 0) > 0 ? 'font-semibold text-on-surface' : 'text-on-surface-muted'}>
            {dom.unreadAlerts ?? 0} unread
          </span>
        </div>
      ),
    },
    {
      id: 'actions',
      header: 'Actions',
      align: 'right',
      emptyText: null,
      cell: (dom) => (
        <div className="flex items-center justify-end gap-2">
          <Link href={`/dashboard/domains/${dom.id}`} className={getButtonClassName('secondary', 'sm')}>
            <span>{dom.isVerified ? 'Details' : 'Verify Ownership'}</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
          <RowMenu
            label={`More actions for ${dom.name}`}
            items={[
              ...(canEdit
                ? [{
                    label: 'Run scan',
                    icon: <Radar className="h-3.5 w-3.5" aria-hidden="true" />,
                    disabled: orgScanMutation.isPending,
                    onSelect: () => void startScan(dom.name),
                  }]
                : []),
              ...(canManageWorkspace
                ? [{
                    label: 'Remove domain',
                    icon: <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />,
                    danger: true,
                    disabled: removeMutation.isPending,
                    onSelect: () => setPendingRemoveDomain({ id: dom.id, name: dom.name }),
                  }]
                : []),
            ]}
          />
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Your domains"
        description="Add your store domain, confirm you own it, and scan it any time. Choose which domains get ongoing protection."
      />

      {/* Summary figures only help once there is more than one domain to compare. */}
      {totalDomains > 1 && (
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Card>
          <p className="text-caption font-semibold uppercase text-on-surface-muted">
            Managed Domains
          </p>
          <p className="mt-2 text-[28px] font-bold text-on-surface">
            {totalDomains}
            {maxDomains ? ` / ${maxDomains}` : ""}
          </p>
          <p className="mt-1 text-caption text-on-surface-subtle">
            {verifiedCount} DNS-verified{pageScopeNote}
          </p>
        </Card>
        <Card>
          <p className="text-caption font-semibold uppercase text-on-surface-muted">
            Average Health{pageScopeNote}
          </p>
          <p className="mt-2 text-[28px] font-bold text-on-surface">
            {averageScore === null ? "—" : `${averageScore}/100`}
          </p>
        </Card>
        <Card>
          <p className="text-caption font-semibold uppercase text-on-surface-muted">
            Urgent Fixes{pageScopeNote}
          </p>
          <p className="mt-2 text-[28px] font-bold text-on-surface">
            {urgentFixCount}
          </p>
        </Card>
        {unreadAlertCount > 0 && (
        <Card>
          <p className="text-caption font-semibold uppercase text-on-surface-muted">
            Unread Alerts{pageScopeNote}
          </p>
          <p className="mt-2 text-[28px] font-bold text-on-surface">
            {unreadAlertCount}
          </p>
        </Card>
        )}
      </div>
      )}

      {canEdit && (
        <Card>
          <div className="flex items-center gap-2">
            <Plus className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="text-h3 font-semibold text-on-surface">
              Add Managed Domain
            </h2>
          </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSuccessMsg(null);
            setDomainFieldError(null);
            setErrorMsg(null);
            addMutation.mutate();
          }}
          className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto] sm:items-end"
        >
          <div className="min-w-0">
            <label
              htmlFor="managed-domain-input"
              className="mb-1.5 block text-caption font-semibold text-on-surface-subtle"
            >
              Domain
            </label>
            <Input
              id="managed-domain-input"
              type="text"
              required
              value={domainInput}
              onChange={(e) => {
                setDomainInput(e.target.value);
                setDomainFieldError(null);
              }}
              placeholder="mystore.com"
              aria-invalid={Boolean(domainFieldError)}
              aria-describedby={
                domainFieldError ? "managed-domain-input-error" : undefined
              }
              className="w-full min-w-0 rounded-lg border border-outline bg-surface px-3 py-2 font-mono text-body-sm text-on-surface focus:border-primary focus:outline-none"
            />
            {domainFieldError && (
              <p
                id="managed-domain-input-error"
                className="mt-1 text-caption text-error"
              >
                {domainFieldError}
              </p>
            )}
          </div>
          <Button
            type="submit"
            disabled={addMutation.isPending || atDomainLimit}
            className="min-h-[44px]"
          >
            {addMutation.isPending ? "Adding..." : "Add Domain"}
          </Button>
        </form>
        {atDomainLimit && (
          <p role="status" className="mt-3 text-caption text-on-surface-subtle">
            This workspace has reached its limit of {maxDomains} saved domains. Remove a
            domain to add another.
          </p>
        )}
        {successMsg && (
          <p
            role="status"
            aria-live="polite"
            className="mt-3 text-body-sm text-on-surface-subtle"
          >
            {successMsg}
          </p>
        )}
      </Card>
      )}
      {canEdit && justAdded && (
        <Alert
          variant="success"
          title={`${justAdded.name} is saved. Next: confirm you own it`}
          action={
            <Link
              href={`/dashboard/domains/${justAdded.id}`}
              className={getButtonClassName("primary", "sm")}
            >
              Confirm ownership
            </Link>
          }
        >
          This takes a couple of minutes and unlocks the step-by-step fix tools and ongoing protection.
          You can already scan the domain without it.
        </Alert>
      )}
      {!canEdit && (
        <ViewerWorkspaceNotice
          variant="inline"
          hint="add domains, run scans or change protection"
        />
      )}

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-body-sm text-on-error-container"
        >
          {errorMsg}
        </div>
      )}
      {isTruncated && (
        <Alert variant="warning" title="Showing part of your domains">
          Showing {domains.length} of {totalDomains} domains on this page.
          Search, filters and the summary figures above (health, urgent fixes,
          alerts, verified) cover this page only. Use the page controls below
          to see the rest.
        </Alert>
      )}

      <p className="text-body-sm text-on-surface-muted">
        Want ongoing monitoring and alerts?{' '}
        <Link href="/dashboard/protected-domains" className="font-semibold text-primary hover:underline">
          Choose which domains to protect
        </Link>
        .
      </p>

      <Card className="overflow-hidden" padding="none">
        {(domains.length > 5 ||
          JSON.stringify(filters) !== JSON.stringify(DEFAULT_DOMAIN_FILTERS)) && (
        <div className="border-b border-outline-subtle p-4">
          <DomainFilterBar
            idPrefix="domains-list"
            filters={filters}
            onChange={setFilters}
            resultCount={visibleDomains.length}
            totalCount={domains.length}
          />
          <div className="mt-3">
            <SavedViewsBar userId={userId} filters={filters} onApply={setFilters} />
          </div>
        </div>
        )}
        <DataTable
          caption="Managed domains"
          columns={domainColumns}
          rows={visibleDomains}
          getRowKey={(dom) => dom.id}
          isLoading={domainsQuery.isLoading}
          loadingLabel="Loading managed domains"
          error={
            domainsQuery.error
              ? domainsQuery.error instanceof Error
                ? domainsQuery.error.message
                : "Unable to load domains."
              : null
          }
          onRetry={() => void domainsQuery.refetch()}
          emptyTitle={noDomainsYet ? "No managed domains yet" : "No domains match your filters."}
          emptyDescription={noDomainsYet ? addDomainHint : undefined}
          emptyAction={noDomainsYet ? undefined : clearFiltersButton}
        />
        <Pagination
          page={page}
          limit={limit}
          total={domainsQuery.data?.total ?? 0}
          onPageChange={setPage}
          onPageSizeChange={(l) => {
            setLimit(l);
            setPage(1);
          }}
          pageSizeOptions={[25]}
          isLoading={domainsQuery.isFetching}
        />
      </Card>

      <ConfirmDialog
        open={Boolean(pendingRemoveDomain)}
        title="Remove managed domain?"
        description={
          pendingRemoveDomain
            ? `Remove ${pendingRemoveDomain.name} from your managed domains? Protection and scheduled monitoring for this domain will also stop.`
            : ""
        }
        confirmLabel="Remove Domain"
        variant="danger"
        isPending={removeMutation.isPending}
        onCancel={() => setPendingRemoveDomain(null)}
        onConfirm={() => {
          if (pendingRemoveDomain) {
            removeMutation.mutate(pendingRemoveDomain.id);
          }
        }}
      />
    </div>
  );
}

export default function DomainsListPage() {
  const user = useCurrentUser();
  return (
    <Suspense fallback={null}>
      <DomainsListContent userId={user.id} />
    </Suspense>
  );
}
