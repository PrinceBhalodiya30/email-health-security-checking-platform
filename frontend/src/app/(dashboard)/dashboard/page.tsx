"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowRight, FileText, Radar } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, useMemo, useRef, useState, type SyntheticEvent } from "react";
import { DomainFilterBar } from "@/features/domains/domain-filter-bar";
import {
  DEFAULT_DOMAIN_FILTERS,
  aggregateMultiScanTrend,
  averageDomainScore,
  collectUrgentFixes,
  filterAndSortDomains,
  type UrgentFindingSummary,
} from "@/features/domains/domain-list-utils";
import {
  ScoreSparkline,
  ScoreTrendChart,
  type ScoreTrendPoint,
} from "@/features/domains/score-sparkline";
import { useDomainFilters } from "@/features/domains/use-domain-filters";
import {
  LIST_POLL_MS,
  LIVE_QUERY_OPTIONS,
  scansListRefetchInterval,
} from "@/features/live/polling";
import { useUnreadAlertCount } from "@/features/notifications/use-unread-alerts";
import { useCurrentUser } from "@/features/auth/current-user";
import { OverviewPlanStatus } from "@/features/billing/components/overview-status";
import { useEntitlements } from "@/features/billing/use-billing";
import { StatusBadge } from "@/components/ui/badge";
import { humanizeEnum } from "@/features/notifications/alert-labels";
import { PageHeader } from "@/components/ui/page-header";
import { ServiceOptionsCard } from "@/features/billing/components/service-options-card";
import { OnboardingChecklist } from "@/features/domains/onboarding-checklist";
import { Button, getButtonClassName } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { Card } from "@/components/ui/card";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { DateCell, ScoreCell } from "@/components/ui/table-cells";
import { EmptyState } from "@/components/ui/empty-state";
import { SkeletonRows } from "@/components/ui/skeleton";
import { PaginatedResponse } from "@/components/ui/pagination";
import { useCreateUserScanMutation } from "@/features/scanner/hooks/use-public-scan";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { apiRequest } from "@/lib/api/client";
import { Input, Select } from "@/components/ui/field";
import { domainScanSchema } from "@/lib/validations/scan";

interface ScanHistoryItem {
  scanId: string;
  domain: string;
  domainId: string | null;
  source?: string;
  status: string;
  scoreTotal: number | null;
  grade: string | null;
  createdAt: string;
}

interface ScanHistoryResponse {
  items: ScanHistoryItem[];
  total: number;
  page: number;
  limit: number;
}

interface ManagedDomainSummary {
  id: string;
  name: string;
  isVerified: boolean;
  currentScore: number | null;
  currentGrade: string | null;
  scoreTrend?: Array<{ score: number; scannedAt: string }>;
  urgentFixes?: number;
  urgentFindings?: UrgentFindingSummary[];
}

function queryErrorMessage(error: unknown, fallback: string): string | null {
  if (!error) return null;
  return error instanceof Error ? error.message : fallback;
}

interface KpiCardData {
  key: string;
  label: string;
  value: string | number;
  note: string;
}

/** Only cards that carry information are passed in; the grid adapts to however many there are. */
function DashboardKpiCards({ cards }: Readonly<{ cards: KpiCardData[] }>) {
  if (cards.length === 0) return null;
  return (
    <div
      className={`grid grid-cols-2 gap-3 sm:gap-4 ${
        cards.length >= 4
          ? "lg:grid-cols-4"
          : cards.length === 3
            ? "lg:grid-cols-3"
            : ""
      }`}
    >
      {cards.map((card) => (
        <Card key={card.key}>
          <p className="text-caption font-semibold uppercase text-on-surface-muted">
            {card.label}
          </p>
          <p className="mt-2 text-[28px] font-bold text-on-surface">
            {card.value}
          </p>
          <p className="mt-1 text-caption text-on-surface-subtle">
            {card.note}
          </p>
        </Card>
      ))}
    </div>
  );
}

/** The one place on the Overview to start a scan. */
function QuickScanForm({
  userId,
  variant,
}: Readonly<{ userId: string; variant: "hero" | "compact" }>) {
  const router = useRouter();
  const [domain, setDomain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const scan = useCreateUserScanMutation(userId);

  const submit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = domainScanSchema.safeParse({ domain });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Enter a valid domain.");
      return;
    }
    const target = parsed.data.domain;
    setDomain(target);
    setError(null);
    try {
      const res = await scan.mutateAsync(target);
      router.push(`/dashboard/scans/${res.scanId}/progress`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Unable to start scan.");
    }
  };

  return (
    <div
      className={variant === "hero" ? "w-full max-w-xl" : "w-full sm:w-auto"}
    >
      <form
        noValidate
        onSubmit={(event) => {
          void submit(event);
        }}
        className="flex w-full flex-col gap-2 sm:flex-row sm:items-center"
      >
        <label htmlFor={`overview-scan-${variant}`} className="sr-only">
          Domain to scan
        </label>
        <Input
          id={`overview-scan-${variant}`}
          type="text"
          inputMode="url"
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          value={domain}
          onChange={(e) => {
            setDomain(e.target.value);
            if (error) setError(null);
          }}
          placeholder="Your domain, e.g. mystore.com"
          className="w-full rounded-lg border border-outline bg-surface px-3 py-1.5 font-mono text-body-sm text-on-surface focus:border-primary focus:outline-none sm:w-72 xl:w-80"
        />
        <Button
          type="submit"
          size={variant === "hero" ? "md" : "sm"}
          disabled={scan.isPending}
          className="w-full sm:w-auto"
        >
          <Radar className="h-4 w-4" aria-hidden="true" />
          <span>{scan.isPending ? "Starting..." : "Scan domain"}</span>
        </Button>
      </form>
      {error && (
        <div
          role="alert"
          className="mt-2 rounded-lg border border-error/30 bg-error-container p-3 text-body-sm text-on-error-container"
        >
          {error}
        </div>
      )}
    </div>
  );
}

function DashboardOverviewContent({ userId }: Readonly<{ userId: string }>) {
  const { isViewer, activeWorkspace, canManageWorkspace } =
    useActiveWorkspace();
  const entitlements = useEntitlements(activeWorkspace?.id).data;

  const recentScansQuery = useQuery({
    queryKey: ["scans", userId, activeWorkspace?.id ?? "", "recent-overview"],
    queryFn: () => apiRequest<ScanHistoryResponse>("/scans?page=1&limit=5"),
    refetchInterval: (query) =>
      scansListRefetchInterval(query.state.data?.items) || LIST_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });

  const domainsQuery = useQuery({
    queryKey: ["domains", userId, activeWorkspace?.id ?? ""],
    queryFn: () =>
      apiRequest<PaginatedResponse<ManagedDomainSummary>>(
        "/domains?page=1&limit=100",
      ),
    refetchInterval: LIST_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });

  const alertsQuery = useUnreadAlertCount(userId);
  const [filters, setFilters] = useDomainFilters();

  const recentScans = (recentScansQuery.data?.items ?? []).slice(0, 3);
  const domains = useMemo(
    () => domainsQuery.data?.items ?? [],
    [domainsQuery.data],
  );
  const verifiedDomains = domains.filter((d) => d.isVerified).length;
  const { average: avgScore, scoredCount } = averageDomainScore(domains);
  const visibleDomains = useMemo(
    () => filterAndSortDomains(domains, filters),
    [domains, filters],
  );
  const urgentFixes = useMemo(() => collectUrgentFixes(domains), [domains]);
  const aggregate = useMemo(() => aggregateMultiScanTrend(domains), [domains]);
  const [selectedTrendDomainId, setSelectedTrendDomainId] = useState<string>("all");
  const trendCardRef = useRef<HTMLDivElement>(null);

  const selectedTrendDomain = useMemo(
    () =>
      selectedTrendDomainId === "all"
        ? null
        : (domains.find((d) => d.id === selectedTrendDomainId) ?? null),
    [domains, selectedTrendDomainId],
  );

  const trendPoints = useMemo<ScoreTrendPoint[]>(() => {
    if (selectedTrendDomain) {
      return (selectedTrendDomain.scoreTrend ?? []).map((pt) => ({
        score: pt.score,
        dateLabel: new Date(pt.scannedAt).toLocaleDateString(undefined, {
          month: "short",
          day: "numeric",
        }),
      }));
    }
    return aggregate.map((score) => ({ score }));
  }, [aggregate, selectedTrendDomain]);

  const showTrendCard =
    aggregate.length >= 2 ||
    domains.some((d) => (d.scoreTrend?.length ?? 0) >= 1);

  const domainColumns: DataTableColumn<ManagedDomainSummary>[] = [
    {
      id: "domain",
      header: "Domain",
      primary: true,
      className: "break-all font-mono font-semibold text-on-surface",
      cell: (dom) => dom.name,
    },
    {
      id: "verification",
      header: "Verification",
      cell: (dom) => (
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={dom.isVerified ? "PASS" : "WARN"} />
          <span className="text-caption text-on-surface-subtle">
            {dom.isVerified ? "Verified" : "Not verified"}
          </span>
        </div>
      ),
    },
    {
      id: "score",
      header: "Score / Grade",
      cell: (dom) => (
        <ScoreCell score={dom.currentScore} grade={dom.currentGrade} />
      ),
    },
    {
      id: "trend",
      header: "Trend",
      cell: (dom) => (
        <ScoreSparkline
          scores={(dom.scoreTrend ?? []).map((p) => p.score)}
          onInspect={() => {
            setSelectedTrendDomainId(dom.id);
            trendCardRef.current?.scrollIntoView({
              behavior: "smooth",
              block: "nearest",
            });
          }}
        />
      ),
    },
    {
      id: "details",
      header: "Details",
      align: "right",
      cell: (dom) => (
        <Link
          href={`/dashboard/domains/${dom.id}`}
          className={getButtonClassName("secondary", "sm")}
        >
          <span>{dom.isVerified ? "View details" : "Verify ownership"}</span>
        </Link>
      ),
    },
  ];

  const scanColumns: DataTableColumn<ScanHistoryItem>[] = [
    {
      id: "domain",
      header: "Domain",
      primary: true,
      className: "break-all font-mono font-semibold text-on-surface",
      cell: (scan) => scan.domain,
    },
    {
      id: "score",
      header: "Score / Grade",
      cell: (scan) => <ScoreCell score={scan.scoreTotal} grade={scan.grade} />,
    },
    {
      id: "status",
      header: "Status",
      cell: (scan) => <StatusBadge status={scan.status} />,
    },
    {
      id: "date",
      header: "Date",
      cell: (scan) => <DateCell value={scan.createdAt} />,
    },
    {
      id: "actions",
      header: "Actions",
      align: "right",
      cell: (scan) => (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Link
            href={`/dashboard/scans/${scan.scanId}`}
            className={getButtonClassName("secondary", "sm")}
          >
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
            <span>View report</span>
          </Link>
        </div>
      ),
    },
  ];

  const loading = domainsQuery.isLoading || recentScansQuery.isLoading;
  const loadFailed =
    Boolean(domainsQuery.error) || Boolean(recentScansQuery.error);
  const domainTotal = domainsQuery.data?.total ?? 0;
  const scanTotal = recentScansQuery.data?.total ?? 0;
  // The overview aggregates only the fetched slice (limit=100); flag it rather than imply it is global.
  const domainsTruncated = domainTotal > domains.length;
  const isFresh =
    !loading && !loadFailed && domainTotal === 0 && scanTotal === 0;
  const showAlertsCard =
    Boolean(entitlements?.automatedAlerts) ||
    (alertsQuery.data?.unreadCount ?? 0) > 0;

  const kpiCards: KpiCardData[] = [];
  if (!isFresh && !loading) {
    kpiCards.push({
      key: "domains",
      label: "Domains",
      value: domainsQuery.error ? "—" : domainTotal,
      note: domainsQuery.error
        ? "Unable to load domains"
        : `${verifiedDomains} with ownership verified${domainsTruncated ? " (of first " + domains.length + ")" : ""}`,
    });
    if (scoredCount > 0) {
      kpiCards.push({
        key: "score",
        label: "Average score",
        value: `${avgScore}/100`,
        note: `Across ${scoredCount} scored domain${scoredCount === 1 ? "" : "s"}${domainsTruncated ? " (first " + domains.length + " domains)" : ""}`,
      });
    }
    kpiCards.push({
      key: "scans",
      label: "Scans",
      value: recentScansQuery.error ? "—" : scanTotal,
      note: recentScansQuery.error
        ? "Unable to load scan count"
        : "In your scan history",
    });
    if (showAlertsCard) {
      kpiCards.push({
        key: "alerts",
        label: "Unread alerts",
        value: alertsQuery.error ? "—" : (alertsQuery.data?.unreadCount ?? 0),
        note: alertsQuery.error
          ? "Unable to load alerts"
          : "From your protected domains",
      });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 xl:flex-row xl:items-center">
        <PageHeader
          title="Overview"
          description={
            isFresh
              ? "Check how well your store's email is set up."
              : "How your domains are doing and what to fix next."
          }
        />
        {isViewer ? (
          <span className="inline-flex items-center rounded-full border border-outline-subtle bg-surface px-3 py-1 text-caption font-medium text-on-surface-muted">
            View-only access in {activeWorkspace?.name ?? "workspace"}
          </span>
        ) : (
          !isFresh && <QuickScanForm userId={userId} variant="compact" />
        )}
      </div>

      {isFresh && !isViewer && (
        <Card aria-labelledby="first-scan-title" className="space-y-4">
          <div>
            <h2
              id="first-scan-title"
              className="text-h2 font-bold text-on-surface"
            >
              Scan your first domain
            </h2>
            <p className="mt-1 max-w-2xl text-body text-on-surface-subtle">
              Enter the domain you send your store emails from. In a minute you
              get a score and a plain-English list of what to fix. Scanning and
              reports are free.
            </p>
          </div>
          <QuickScanForm userId={userId} variant="hero" />
        </Card>
      )}
      {isFresh && isViewer && (
        <Card>
          <EmptyState
            title="No domains yet"
            description="Ask the workspace owner to add a domain. You will see its scans and reports here."
          />
        </Card>
      )}

      {!isFresh && !loading && !loadFailed && (
        <OnboardingChecklist
          domainCount={domainTotal}
          verifiedDomainCount={verifiedDomains}
          scanCount={scanTotal}
          canManage={!isViewer}
          protectActive={entitlements ? entitlements.tier !== "FREE" : undefined}
          urgentFixCount={domains.reduce((t, d) => t + (d.urgentFixes ?? 0), 0)}
        />
      )}

      <OverviewPlanStatus />

      {/* Upgrade options appear only after the user has seen a first result. */}
      {scanTotal > 0 && canManageWorkspace && (
        <ServiceOptionsCard
          verifiedDomainIds={
            domainsTruncated
              ? undefined
              : domains.filter((d) => d.isVerified).map((d) => d.id)
          }
        />
      )}

      <DashboardKpiCards cards={kpiCards} />

      {domainsTruncated && (
        <Alert variant="warning" title="Showing part of your domains">
          This overview loads the first {domains.length} of {domainTotal}{" "}
          domains. Average score, urgent fixes, trend and the domain list
          below cover those domains only. Open Manage Domains for the full list.
        </Alert>
      )}

      {/* Urgent fixes (+ trend once there is a history to show) */}
      {(domainsQuery.isLoading || Boolean(domainsQuery.error) || domains.length > 0) && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card className={showTrendCard ? undefined : "lg:col-span-2"}>
            <h2 className="text-h3 font-semibold text-on-surface">
              Urgent fixes
            </h2>
            <p className="text-caption text-on-surface-muted">
              Highest-severity findings from the latest scan of each domain.
            </p>
            {domainsQuery.isLoading && (
              <div className="mt-4">
                <SkeletonRows rows={2} label="Loading urgent fixes" />
              </div>
            )}
            {domainsQuery.error && (
              <Alert variant="error" className="mt-4">
                Unable to load urgent fixes.
              </Alert>
            )}
            {!domainsQuery.isLoading &&
              !domainsQuery.error &&
              urgentFixes.length === 0 && (
                <EmptyState
                  className="py-6"
                  title="No urgent fixes right now"
                  description="Nothing high or critical was found in the latest scans."
                />
              )}
            {urgentFixes.length > 0 && (
              <ul className="mt-3 divide-y divide-outline-subtle">
                {urgentFixes.map((fix) => (
                  <li
                    key={`${fix.domainId}-${fix.title}`}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-body-sm"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-on-surface">{fix.title}</p>
                      <p className="font-mono text-caption text-on-surface-muted">
                        {fix.domainName}
                        {fix.severity ? ` · ${humanizeEnum(fix.severity)} priority` : ""}
                      </p>
                    </div>
                    <Link
                      href={`/dashboard/domains/${fix.domainId}`}
                      className={getButtonClassName("secondary", "sm")}
                    >
                      <span>Fix this</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {showTrendCard && (
            <div ref={trendCardRef}>
              <Card className="h-full">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-h3 font-semibold text-on-surface">
                      Score trend
                    </h2>
                    <p className="text-caption text-on-surface-muted">
                      {selectedTrendDomain
                        ? `Recent scan history for ${selectedTrendDomain.name}.`
                        : aggregate.length >= 2
                          ? "Average across domains with multiple scans."
                          : "Select a domain or run a second scan to track changes."}
                    </p>
                  </div>
                  {domains.length > 0 && (
                    <Select
                      aria-label="Filter score trend by domain"
                      value={selectedTrendDomain ? selectedTrendDomain.id : "all"}
                      onChange={(e) => setSelectedTrendDomainId(e.target.value)}
                      className="h-8 w-auto max-w-[220px] rounded-lg border border-outline bg-surface px-2.5 text-caption font-medium text-on-surface focus:border-primary focus:outline-none"
                    >
                      <option value="all">All domains (avg)</option>
                      {domains.map((dom) => (
                        <option key={dom.id} value={dom.id}>
                          {dom.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </div>
                <div className="mt-4">
                  <ScoreTrendChart
                    points={trendPoints}
                    label={
                      selectedTrendDomain
                        ? `Score trend for ${selectedTrendDomain.name}`
                        : "Average score trend"
                    }
                  />
                </div>
              </Card>
            </div>
          )}
        </div>
      )}

      {/* Domain list with search / sort / filter */}
      {(domainsQuery.isLoading || Boolean(domainsQuery.error) || domains.length > 0) && (
        <Card className="overflow-hidden" padding="none">
          <div className="space-y-3 border-b border-outline-subtle px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-h3 font-semibold text-on-surface">
                Your domains
              </h2>
              <Link
                href="/dashboard/domains"
                className={getButtonClassName("secondary", "sm")}
              >
                <span>Manage Domains</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
            {/* Search and filters only earn their space once the list is long. */}
            {domains.length > 5 && (
              <DomainFilterBar
                idPrefix="overview-domains"
                filters={filters}
                onChange={setFilters}
                resultCount={visibleDomains.length}
                totalCount={domains.length}
              />
            )}
          </div>
          <DataTable
            caption="Your domains"
            columns={domainColumns}
            rows={visibleDomains}
            getRowKey={(dom) => dom.id}
            isLoading={domainsQuery.isLoading}
            error={queryErrorMessage(
              domainsQuery.error,
              "Unable to load domains.",
            )}
            onRetry={() => void domainsQuery.refetch()}
            loadingLabel="Loading domains"
            emptyTitle={
              domains.length === 0
                ? "No managed domains yet"
                : "No domains match your filters."
            }
            emptyDescription={
              domains.length === 0
                ? "Add one from the Domains page."
                : undefined
            }
            emptyAction={
              domains.length === 0 ? undefined : (
                <button
                  type="button"
                  onClick={() => setFilters(DEFAULT_DOMAIN_FILTERS)}
                  className="text-body-sm font-medium text-primary hover:underline"
                >
                  Clear search and filters
                </button>
              )
            }
          />
        </Card>
      )}

      {/* Recent Scans Preview */}
      {(recentScansQuery.isLoading || Boolean(recentScansQuery.error) || scanTotal > 0) && (
        <Card className="overflow-hidden" padding="none">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-subtle px-5 py-4">
            <div>
              <h2 className="text-h3 font-semibold text-on-surface">
                Recent Scans
              </h2>
              <p className="text-caption text-on-surface-muted">
                Your three most recent scans.
              </p>
            </div>
            <Link
              href="/dashboard/scans"
              className={getButtonClassName("secondary", "sm")}
            >
              <span>All scans</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>

          <DataTable
            caption="Recent scans"
            columns={scanColumns}
            rows={recentScans}
            getRowKey={(scan) => scan.scanId}
            isLoading={recentScansQuery.isLoading}
            error={queryErrorMessage(
              recentScansQuery.error,
              "Unable to load recent scans.",
            )}
            onRetry={() => void recentScansQuery.refetch()}
            loadingLabel="Loading recent scans"
            emptyTitle="No scans yet"
            emptyDescription="Scan a domain to see it here."
          />
        </Card>
      )}
    </div>
  );
}

export default function DashboardOverviewPage() {
  const user = useCurrentUser();
  return (
    <Suspense fallback={null}>
      <DashboardOverviewContent userId={user.id} />
    </Suspense>
  );
}
