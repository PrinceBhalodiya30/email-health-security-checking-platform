"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Globe, Plus, Radar, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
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
import { Button, getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Pagination, PaginatedResponse } from "@/components/ui/pagination";
import { useCreateUserScanMutation } from "@/features/scanner/hooks/use-public-scan";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { apiRequest } from "@/lib/api/client";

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

function TrendSparkline({
  values,
}: Readonly<{ values: Array<{ score: number }> }>) {
  if (values.length < 2) {
    return <span className="text-[12px] text-on-surface-muted">—</span>;
  }
  const scores = values.map((item) => item.score);
  const width = 92;
  const height = 28;
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  const range = max - min || 1;
  const points = scores
    .map((score, index) => {
      const x = (index / (scores.length - 1)) * width;
      const y = height - ((score - min) / range) * (height - 4) - 2;
      return `${x},${y}`;
    })
    .join(" ");
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`Score trend from ${scores[0]} to ${scores.at(-1)}`}
    >
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        className="text-primary"
      />
    </svg>
  );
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
  const [dnsProvider, setDnsProvider] = useState("");
  const [mailProvider, setMailProvider] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [pendingRemoveDomain, setPendingRemoveDomain] = useState<{
    id: string;
    name: string;
  } | null>(null);

  useEffect(() => {
    if (!successMsg) return;
    const timer = setTimeout(() => setSuccessMsg(null), 4000);
    return () => clearTimeout(timer);
  }, [successMsg]);
  const { canEdit, canManageWorkspace } = useActiveWorkspace();
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const orgScanMutation = useCreateUserScanMutation(userId);

  const domainsQuery = useQuery({
    queryKey: ["domains", userId, page, limit],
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
          ...(dnsProvider.trim() ? { dnsProvider: dnsProvider.trim() } : {}),
          ...(mailProvider.trim() ? { mailProvider: mailProvider.trim() } : {}),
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
      setDnsProvider("");
      setMailProvider("");
      setPage(1);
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
      router.push(`/scans/${res.scanId}`);
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : "Unable to start scan.",
      );
    }
  };

  const renderActions = (dom: (typeof domains)[number], className: string) => (
    <div className={className}>
      {canEdit && (
        <Button
          size="sm"
          variant="secondary"
          disabled={orgScanMutation.isPending}
          onClick={() => void startScan(dom.name)}
        >
          <Radar className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Scan</span>
        </Button>
      )}
      <Link
        href={`/dashboard/domains/${dom.id}`}
        className={getButtonClassName("secondary", "sm")}
      >
        <span>
          {dom.isVerified ? "Monitoring & Details" : "Verify Ownership"}
        </span>
        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
      </Link>
      {canManageWorkspace && (
        <button
          type="button"
          disabled={removeMutation.isPending}
          onClick={() =>
            setPendingRemoveDomain({ id: dom.id, name: dom.name })
          }
          aria-label={`Remove ${dom.name}`}
          className="rounded-lg border border-outline p-2 text-on-surface-muted hover:border-error hover:text-error cursor-pointer disabled:opacity-50"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );

  // Empty / loading / no-match states are shared by the table and the mobile card list.
  let stateContent: React.ReactNode = null;
  if (domainsQuery.isLoading) {
    stateContent = "Loading managed domains...";
  } else if (domains.length === 0) {
    stateContent = "No managed domains yet. Add your storefront domain above.";
  } else if (visibleDomains.length === 0) {
    stateContent = (
      <>
        <p className="font-medium text-on-surface">
          No domains match your filters.
        </p>
        <button
          type="button"
          onClick={() => setFilters(DEFAULT_DOMAIN_FILTERS)}
          className="mt-2 text-[13px] font-medium text-primary hover:underline"
        >
          Clear search and filters
        </button>
      </>
    );
  }

  let tableBody: React.ReactNode;
  let mobileList: React.ReactNode;
  if (stateContent) {
    tableBody = (
      <tr>
        <td
          colSpan={9}
          className="px-3 py-10 sm:px-5 text-center text-on-surface-muted"
        >
          {stateContent}
        </td>
      </tr>
    );
    mobileList = (
      <div className="px-4 py-10 text-center text-on-surface-muted">
        {stateContent}
      </div>
    );
  } else {
    tableBody = visibleDomains.map((dom) => {
      const verification = formatVerificationLabel(dom);
      return (
        <tr key={dom.id} className="hover:bg-surface-subtle/60">
          <td className="px-3 py-3.5 sm:px-5">
            <div className="flex items-center gap-2 font-mono font-semibold text-on-surface">
              <Globe
                className="h-4 w-4 text-on-surface-muted"
                aria-hidden="true"
              />
              <span>{dom.name}</span>
            </div>
          </td>
          <td className="px-3 py-3.5 sm:px-5">
            <StatusBadge status={verification.badge} />
            <span className="ml-2 text-[12px] text-on-surface-subtle">
              {verification.text}
            </span>
          </td>
          <td className="px-3 py-3.5 sm:px-5 font-mono text-[12px] tabular-nums text-on-surface">
            {dom.currentScore !== null
              ? `${dom.currentScore}/100 (${dom.currentGrade ?? "—"})`
              : "—"}
          </td>
          <td className="hidden px-3 py-3.5 sm:px-5 2xl:table-cell">
            <TrendSparkline values={dom.scoreTrend ?? []} />
          </td>
          <td className="hidden px-3 py-3.5 sm:px-5 xl:table-cell font-mono text-[12px] capitalize text-on-surface">
            {dom.dmarcPolicy ?? "—"}
          </td>
          <td className="hidden px-3 py-3.5 sm:px-5 xl:table-cell tabular-nums text-on-surface">
            {dom.urgentFixes ?? 0}
          </td>
          <td className="hidden px-3 py-3.5 sm:px-5 tabular-nums text-on-surface 2xl:table-cell">
            {dom.unreadAlerts ?? 0}
          </td>
          <td className="hidden px-3 py-3.5 sm:px-5 text-on-surface-subtle 2xl:table-cell">
            {[dom.dnsProvider, dom.mailProvider].filter(Boolean).join(" · ") ||
              "—"}
          </td>
          <td className="px-3 py-3.5 sm:px-5">
            {renderActions(dom, "flex flex-wrap items-center justify-end gap-2")}
          </td>
        </tr>
      );
    });
    mobileList = (
      <ul className="divide-y divide-outline-subtle">
        {visibleDomains.map((dom) => {
          const verification = formatVerificationLabel(dom);
          const providers =
            [dom.dnsProvider, dom.mailProvider].filter(Boolean).join(" · ") ||
            "—";
          return (
            <li key={dom.id} className="space-y-3 p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2 font-mono font-semibold text-on-surface">
                  <Globe
                    className="h-4 w-4 shrink-0 text-on-surface-muted"
                    aria-hidden="true"
                  />
                  <span className="break-all">{dom.name}</span>
                </div>
                <div className="shrink-0 font-mono text-[13px] font-semibold tabular-nums text-on-surface">
                  {dom.currentScore !== null
                    ? `${dom.currentScore}/100 (${dom.currentGrade ?? "—"})`
                    : "—"}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[12px] text-on-surface-subtle">
                <StatusBadge status={verification.badge} />
                <span>{verification.text}</span>
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[12px]">
                <div>
                  <dt className="text-on-surface-muted">DMARC</dt>
                  <dd className="font-mono capitalize text-on-surface">
                    {dom.dmarcPolicy ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-on-surface-muted">Trend</dt>
                  <dd>
                    <TrendSparkline values={dom.scoreTrend ?? []} />
                  </dd>
                </div>
                <div>
                  <dt className="text-on-surface-muted">Urgent fixes</dt>
                  <dd className="tabular-nums text-on-surface">
                    {dom.urgentFixes ?? 0}
                  </dd>
                </div>
                <div>
                  <dt className="text-on-surface-muted">Unread alerts</dt>
                  <dd className="tabular-nums text-on-surface">
                    {dom.unreadAlerts ?? 0}
                  </dd>
                </div>
                <div className="col-span-2">
                  <dt className="text-on-surface-muted">Providers</dt>
                  <dd className="break-words text-on-surface-subtle">
                    {providers}
                  </dd>
                </div>
              </dl>
              {renderActions(dom, "flex flex-wrap items-center gap-2")}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[24px] font-bold sm:text-[28px] text-on-surface">
          Managed Domains
        </h1>
        <p className="mt-1 text-[14px] text-on-surface-subtle">
          Explicitly add domains to your account, verify ownership via DNS TXT,
          and enable continuous monitoring.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Card>
          <p className="text-[12px] font-semibold uppercase text-on-surface-muted">
            Managed Domains
          </p>
          <p className="mt-2 text-[28px] font-bold text-on-surface">
            {domainsQuery.data?.total ?? domains.length}
            {maxDomains ? ` / ${maxDomains}` : ""}
          </p>
          <p className="mt-1 text-[12px] text-on-surface-subtle">
            {verifiedCount} DNS-verified
          </p>
        </Card>
        <Card>
          <p className="text-[12px] font-semibold uppercase text-on-surface-muted">
            Average Health
          </p>
          <p className="mt-2 text-[28px] font-bold text-on-surface">
            {averageScore === null ? "—" : `${averageScore}/100`}
          </p>
        </Card>
        <Card>
          <p className="text-[12px] font-semibold uppercase text-on-surface-muted">
            Urgent Fixes
          </p>
          <p className="mt-2 text-[28px] font-bold text-on-surface">
            {urgentFixCount}
          </p>
        </Card>
        <Card>
          <p className="text-[12px] font-semibold uppercase text-on-surface-muted">
            Unread Alerts
          </p>
          <p className="mt-2 text-[28px] font-bold text-on-surface">
            {unreadAlertCount}
          </p>
        </Card>
      </div>

      {canEdit && (
        <Card>
          <div className="flex items-center gap-2">
            <Plus className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="text-[16px] font-semibold text-on-surface">
              Add Managed Domain
            </h2>
          </div>

        {(errorMsg || domainsQuery.error) && (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
          >
            {errorMsg ??
              (domainsQuery.error instanceof Error
                ? domainsQuery.error.message
                : "Unable to load domains.")}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSuccessMsg(null);
            setDomainFieldError(null);
            setErrorMsg(null);
            addMutation.mutate();
          }}
          className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4 sm:items-end"
        >
          <div className="min-w-0">
            <label
              htmlFor="managed-domain-input"
              className="mb-1.5 block text-[12px] font-semibold text-on-surface-subtle"
            >
              Domain
            </label>
            <input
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
              className="w-full min-w-0 rounded-lg border border-outline bg-surface px-3 py-2 font-mono text-[13px] text-on-surface focus:border-primary focus:outline-none"
            />
            {domainFieldError && (
              <p
                id="managed-domain-input-error"
                className="mt-1 text-[12px] text-error"
              >
                {domainFieldError}
              </p>
            )}
          </div>
          <label className="min-w-0 flex flex-col gap-1.5 text-[12px] font-semibold text-on-surface-subtle">
            <span>DNS Provider</span>
            <input
              id="managed-domain-dns-provider"
              type="text"
              value={dnsProvider}
              onChange={(e) => setDnsProvider(e.target.value)}
              placeholder="DNS Host (e.g. Cloudflare)"
              className="w-full min-w-0 rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] font-normal text-on-surface focus:border-primary focus:outline-none"
            />
          </label>
          <label className="min-w-0 flex flex-col gap-1.5 text-[12px] font-semibold text-on-surface-subtle">
            <span>Mail Provider</span>
            <input
              id="managed-domain-mail-provider"
              type="text"
              value={mailProvider}
              onChange={(e) => setMailProvider(e.target.value)}
              placeholder="Mail Host (e.g. Google)"
              className="w-full min-w-0 rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] font-normal text-on-surface focus:border-primary focus:outline-none"
            />
          </label>
          <Button type="submit" disabled={addMutation.isPending}>
            {addMutation.isPending ? "Adding..." : "Add Domain"}
          </Button>
        </form>
        {successMsg && (
          <p
            role="status"
            aria-live="polite"
            className="mt-3 text-[13px] text-on-surface-subtle"
          >
            {successMsg}
          </p>
        )}
      </Card>
      )}

      <Card className="p-0 overflow-hidden">
        <div className="border-b border-outline-subtle p-4">
          <DomainFilterBar
            idPrefix="domains-list"
            filters={filters}
            onChange={setFilters}
            resultCount={visibleDomains.length}
            totalCount={domains.length}
          />
        </div>
        <div className="min-[1100px]:hidden">{mobileList}</div>
        <div className="hidden overflow-x-auto min-[1100px]:block">
          <table className="fit-table w-full text-left text-[13px]">
            <thead className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase text-on-surface-muted">
              <tr>
                <th className="px-3 py-3 sm:px-5">Domain</th>
                <th className="px-3 py-3 sm:px-5">DNS Ownership</th>
                <th className="px-3 py-3 sm:px-5">Score / Grade</th>
                <th className="hidden px-3 py-3 sm:px-5 2xl:table-cell">Trend</th>
                <th className="hidden px-3 py-3 sm:px-5 xl:table-cell">DMARC</th>
                <th className="hidden px-3 py-3 sm:px-5 xl:table-cell">Urgent Fixes</th>
                <th className="hidden px-3 py-3 sm:px-5 2xl:table-cell">Unread Alerts</th>
                <th className="hidden px-3 py-3 sm:px-5 2xl:table-cell">Providers</th>
                <th className="px-3 py-3 sm:px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-subtle">
              {tableBody}
            </tbody>
          </table>
        </div>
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
            ? `Remove ${pendingRemoveDomain.name} from your managed domains? Scheduled monitoring for this domain will also stop.`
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
