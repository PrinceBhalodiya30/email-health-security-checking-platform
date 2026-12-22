"use client";

import { StatusBadge } from "@/components/ui/badge";
import { Button,getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { PaginatedResponse,Pagination } from "@/components/ui/pagination";
import { Tabs } from "@/components/ui/tabs";
import { useCurrentUser } from '@/features/auth/current-user';
import {
LIST_POLL_MS,
LIVE_QUERY_OPTIONS,
verificationRefetchInterval,
} from '@/features/live/polling';
import {
  alertLifecycleLabel,
  alertTypeLabel,
} from "@/features/notifications/alert-labels";
import dynamic from "next/dynamic";
import {
fetchDomainLookalikes,
fetchDomainVerificationStatus,
fetchMonitoringFindings,
LookalikeStatus,
regenerateDomainVerificationChallenge,
updateLookalikeStatus
} from "@/features/protection/api/protection.api";
import {
defaultScheduleDraft,
describeSchedule,
ScheduleDraft,
scheduleDraftFromStatus,
toSchedulePayload
} from "@/features/protection/components/monitoring-schedule-editor";
import { ScanComparisonDrawer } from "@/features/scanner/components/scan-comparison-drawer";
import { useCreateUserScanMutation } from "@/features/scanner/hooks/use-public-scan";
import { LookalikeProtectNotice } from "@/features/billing/components/feature-gate-notices";
import { useEntitlements } from "@/features/billing/use-billing";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { apiRequest } from "@/lib/api/client";
import { formatNextScan } from "@/lib/monitoring/format-next-scan";
import { useMutation,useQuery,useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams,useRouter } from "next/navigation";
import { useEffect,useState } from "react";


// Tab-gated panels load on first use instead of shipping with the page.
const AgencyToolsSection = dynamic(
  () =>
    import("@/features/pro/components/domain-pro-panels").then(
      (m) => m.AgencyToolsSection,
    ),
  { loading: () => <SkeletonRows rows={2} label="Loading agency tools" /> },
);
const DmarcReportsPanel = dynamic(
  () =>
    import("@/features/domains/detail/dmarc-panels").then(
      (m) => m.DmarcReportsPanel,
    ),
  { loading: () => <SkeletonRows rows={3} label="Loading DMARC reports" /> },
);
import { DomainHealthTimelineCard,FindingsCard,RelatedScansCard,SCORE_CHART_LIMIT } from "@/features/domains/detail/history-panels";
import { LookalikeWatchCard,MonitorAction,MonitoringControlCard,MonitoringHistoryCard,MonitorNotice } from "@/features/domains/detail/monitoring-panels";
import {
  clearCachedChallenge,
  readCachedChallenge,
  writeCachedChallenge,
} from "@/features/domains/detail/challenge-cache";
import { MonitoringProtectNotice } from "@/features/billing/components/feature-gate-notices";
import { ChallengeResponse,DomainAlertItem,DomainDetail,MonitoringHistoryItem,MonitoringStatus,RelatedScanItem,VerifyResponse } from "@/features/domains/detail/types";
import { VerificationCard } from "@/features/domains/detail/verification-panels";
import { Input } from '@/components/ui/field';
import { Skeleton, SkeletonRows } from '@/components/ui/skeleton';
import { Alert } from "@/components/ui/alert";

type DomainDetailTab = "overview" | "dmarc" | "history" | "alerts";

function DomainDetailContent({
  userId,
  domainId,
}: Readonly<{ userId: string; domainId: string }>) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { canEdit, activeWorkspace } = useActiveWorkspace();
  const entitlements = useEntitlements(activeWorkspace?.id).data;
  const [activeTab, setActiveTab] = useState<DomainDetailTab>("overview");
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("tab");
    if (requested === "overview" || requested === "dmarc" || requested === "history" || requested === "alerts") {
      setActiveTab(requested);
    }
  }, []);
  const [comparePair, setComparePair] = useState<{
    baselineScanId: string;
    targetScanId: string;
  } | null>(null);
  const [challenge, setChallenge] = useState<ChallengeResponse | null>(null);
  useEffect(() => {
    setChallenge(readCachedChallenge(userId, domainId));
  }, [userId, domainId]);
  const [verifyMsg, setVerifyMsg] = useState<VerifyResponse | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [dnsProvider, setDnsProvider] = useState("");
  const [mailProvider, setMailProvider] = useState("");
  const [historyPage, setHistoryPage] = useState(1);
  const [findingsPage, setFindingsPage] = useState(1);
  const [lookalikesPage, setLookalikesPage] = useState(1);
  const [scansPage, setScansPage] = useState(1);
  const [alertsPage, setAlertsPage] = useState(1);
  const [preflightResult, setPreflightResult] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [monitorNotice, setMonitorNotice] = useState<MonitorNotice | null>(
    null,
  );
  const [monitorSchedule, setMonitorSchedule] = useState<ScheduleDraft>(
    defaultScheduleDraft,
  );

  useEffect(() => {
    if (!monitorNotice) return;
    const timer = setTimeout(() => setMonitorNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [monitorNotice]);

  useEffect(() => {
    if (!actionMsg) return;
    const timer = setTimeout(() => setActionMsg(null), 4000);
    return () => clearTimeout(timer);
  }, [actionMsg]);

  const domainQuery = useQuery({
    queryKey: ["domain", userId, domainId],
    queryFn: () => apiRequest<DomainDetail>(`/domains/${domainId}`),
  });

  const scanNowMutation = useCreateUserScanMutation(userId);

  const domainAlertsQuery = useQuery({
    queryKey: ["domain-alerts", userId, domainId, alertsPage],
    queryFn: () =>
      apiRequest<PaginatedResponse<DomainAlertItem>>(
        `/notifications/alerts?domainId=${domainId}&page=${alertsPage}&limit=20`,
      ),
  });

  useEffect(() => {
    if (domainQuery.data) {
      setDnsProvider(domainQuery.data.dnsProvider ?? "");
      setMailProvider(domainQuery.data.mailProvider ?? "");
    }
  }, [domainQuery.data]);

  const relatedScansQuery = useQuery({
    queryKey: [
      "domain-related-scans",
      userId,
      domainQuery.data?.name,
      scansPage,
    ],
    enabled: Boolean(domainQuery.data?.name),
    queryFn: () =>
      apiRequest<PaginatedResponse<RelatedScanItem>>(
        `/scans?domain=${encodeURIComponent(
          domainQuery.data?.name ?? "",
        )}&page=${scansPage}&limit=10`,
      ),
  });

  // A manual or first check runs in the worker, so the result is not ready
  // when the request returns. Poll until the monitor reports a new scan.
  const [pendingCheck, setPendingCheck] = useState<{
    since: number;
    previousScannedAt: string | null;
  } | null>(null);

  const monitoringQuery = useQuery({
    queryKey: ["monitoring", userId, domainId],
    queryFn: () =>
      apiRequest<MonitoringStatus>(`/domains/${domainId}/monitoring`),
    refetchInterval: pendingCheck ? 3000 : LIST_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });

  useEffect(() => {
    if (!pendingCheck) return;
    const lastScannedAt = monitoringQuery.data?.lastScannedAt ?? null;
    if (lastScannedAt && lastScannedAt !== pendingCheck.previousScannedAt) {
      setPendingCheck(null);
      for (const key of [
        "monitoring-history",
        "monitoring-findings",
        "monitoring-lookalikes",
        "domain",
        "domain-alerts",
      ]) {
        void queryClient.invalidateQueries({
          queryKey: [key, userId, domainId],
        });
      }
      const score = monitoringQuery.data?.currentScore;
      setMonitorNotice({
        kind: "success",
        text:
          score !== null && score !== undefined
            ? `Check finished. Latest score: ${score}/100 (${monitoringQuery.data?.currentGrade ?? "—"}).`
            : "Check finished, but the scan did not produce a score. See history for details.",
      });
    } else if (Date.now() - pendingCheck.since > 180_000) {
      setPendingCheck(null);
      setMonitorNotice({
        kind: "error",
        text: "This is taking longer than usual. Please refresh the page in a minute.",
      });
    }
    // dataUpdatedAt changes on every poll, so the timeout is also evaluated.
  }, [
    pendingCheck,
    monitoringQuery.data,
    monitoringQuery.dataUpdatedAt,
    queryClient,
    userId,
    domainId,
  ]);

  useEffect(() => {
    if (monitoringQuery.data?.monitoringDomainId) {
      setMonitorSchedule(scheduleDraftFromStatus(monitoringQuery.data));
    }
  }, [monitoringQuery.data]);

  const verificationQuery = useQuery({
    queryKey: ["domain-verification", userId, domainId],
    queryFn: () => fetchDomainVerificationStatus(domainId),
    // After a challenge is issued, poll until verified / expired / failed.
    refetchInterval: (query) =>
      verificationRefetchInterval(
        Boolean(challenge) || Boolean(query.state.data?.hasActiveChallenge),
        query.state.data?.verificationStatus,
      ),
    ...LIVE_QUERY_OPTIONS,
  });

  const polledVerificationStatus = verificationQuery.data?.verificationStatus;
  useEffect(() => {
    if (polledVerificationStatus === "VERIFIED") {
      setChallenge(null);
      clearCachedChallenge(userId, domainId);
      void queryClient.invalidateQueries({
        queryKey: ["domain", userId, domainId],
      });
    } else if (polledVerificationStatus === "EXPIRED") {
      setChallenge(null);
      clearCachedChallenge(userId, domainId);
    }
  }, [polledVerificationStatus, queryClient, userId, domainId]);

  const historyQuery = useQuery({
    queryKey: ["monitoring-history", userId, domainId, historyPage],
    queryFn: () =>
      apiRequest<PaginatedResponse<MonitoringHistoryItem>>(
        `/domains/${domainId}/monitoring/history?page=${historyPage}&limit=20`,
      ),
    refetchInterval: LIST_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });

  // Chart data is its own query so paging the run list never changes the chart.
  const historyChartQuery = useQuery({
    queryKey: ["monitoring-history", userId, domainId, "chart"],
    queryFn: () =>
      apiRequest<PaginatedResponse<MonitoringHistoryItem>>(
        `/domains/${domainId}/monitoring/history?page=1&limit=${SCORE_CHART_LIMIT}`,
      ),
    refetchInterval: LIST_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });

  const findingsQuery = useQuery({
    queryKey: ["monitoring-findings", userId, domainId, findingsPage],
    queryFn: () => fetchMonitoringFindings(domainId, findingsPage, 10),
    refetchInterval: LIST_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });

  const lookalikesQuery = useQuery({
    queryKey: ["monitoring-lookalikes", userId, domainId, lookalikesPage],
    queryFn: () => fetchDomainLookalikes(domainId, lookalikesPage, 10),
    enabled: Boolean(entitlements?.lookalikeMonitoring || monitoringQuery.data?.enabled),
    refetchInterval: LIST_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });

  const lookalikeStatusMutation = useMutation({
    mutationFn: ({
      lookalikeId,
      status,
    }: {
      lookalikeId: string;
      status: LookalikeStatus;
    }) => updateLookalikeStatus(domainId, lookalikeId, status),
    onMutate: () => {
      setActionErr(null);
      setActionMsg(null);
    },
    onSuccess: (res) => {
      setActionMsg(`Marked ${res.candidateDomain} as ${res.status}.`);
      void queryClient.invalidateQueries({
        queryKey: ["monitoring-lookalikes", userId, domainId],
      });
    },
    onError: (err: unknown) => {
      setActionMsg(null);
      setActionErr(
        err instanceof Error
          ? err.message
          : "Unable to update lookalike status.",
      );
    },
  });

  const issueChallenge = useMutation({
    mutationFn: () => {
      if (challenge || verificationQuery.data?.hasActiveChallenge) {
        return regenerateDomainVerificationChallenge(domainId);
      }
      return apiRequest<ChallengeResponse>(
        `/domains/${domainId}/verify/challenge`,
        { method: "POST" },
      );
    },
    onMutate: () => {
      setActionErr(null);
      setActionMsg(null);
    },
    onSuccess: (res) => {
      setActionErr(null);
      setChallenge(res);
      writeCachedChallenge(userId, domainId, res);
      void queryClient.invalidateQueries({
        queryKey: ["domain-verification", userId, domainId],
      });
    },
    onError: (err: unknown) => {
      setActionMsg(null);
      setActionErr(
        err instanceof Error ? err.message : "We couldn’t create your confirmation code. Please try again.",
      );
    },
  });

  const verifyNow = useMutation({
    mutationFn: () =>
      apiRequest<VerifyResponse>(`/domains/${domainId}/verify`, {
        method: "POST",
      }),
    onMutate: () => {
      setActionErr(null);
      setActionMsg(null);
    },
    onSuccess: (res) => {
      setActionErr(null);
      setVerifyMsg(res);
      if (res.verified) {
        setChallenge(null);
        clearCachedChallenge(userId, domainId);
        void queryClient.invalidateQueries({
          queryKey: ["domain", userId, domainId],
        });
        void queryClient.invalidateQueries({
          queryKey: ["domain-verification", userId, domainId],
        });
      }
    },
    onError: (err: unknown) => {
      setActionMsg(null);
      setActionErr(err instanceof Error ? err.message : "We couldn’t check your domain right now. Please try again in a minute.");
    },
  });

  const monitorAction = useMutation({
    mutationFn: ({
      action,
      schedule,
    }: {
      action: MonitorAction;
      schedule?: ScheduleDraft;
    }) => {
      if (action === "disable") {
        return apiRequest(`/domains/${domainId}/monitoring`, {
          method: "DELETE",
        });
      }
      if (action === "updateSchedule") {
        return apiRequest(`/domains/${domainId}/monitoring`, {
          method: "PATCH",
          body: schedule ? toSchedulePayload(schedule) : {},
        });
      }
      if (action === "runNow") {
        return apiRequest(`/domains/${domainId}/monitoring/run-now`, {
          method: "POST",
        });
      }
      return apiRequest(`/domains/${domainId}/monitoring/${action}`, {
        method: "POST",
        ...(action === "enable" && schedule
          ? { body: toSchedulePayload(schedule) }
          : {}),
      });
    },
    onMutate: () => {
      setActionErr(null);
      setActionMsg(null);
      setMonitorNotice(null);
    },
    onSuccess: (data, variables) => {
      setActionErr(null);
      const next = (data as { nextScanAt?: string | null } | undefined)
        ?.nextScanAt;
      const nextText = next ? ` Next check: ${formatNextScan(next)}.` : "";
      const messages: Record<MonitorAction, string> = {
        enable: "Monitoring enabled.",
        resume: "Monitoring resumed.",
        pause: "Monitoring paused.",
        disable:
          "Monitoring disabled. Your history and schedule are saved and will be restored when you enable it again.",
        updateSchedule: variables.schedule
          ? `Schedule updated: ${describeSchedule(variables.schedule)}.`
          : "Schedule updated.",
        runNow:
          "Check started. This page updates automatically when it finishes.",
      };
      // Shown inside the monitoring card, next to the buttons, so the result
      // is visible without scrolling to the top of the page.
      setMonitorNotice({
        kind: "success",
        text: `${messages[variables.action]}${
          variables.action === "disable" || variables.action === "runNow"
            ? ""
            : nextText
        }`,
      });
      const firstScanQueued =
        variables.action === "enable" &&
        !(data as { baselineScanId?: string | null } | undefined)
          ?.baselineScanId;
      if (variables.action === "runNow" || firstScanQueued) {
        setPendingCheck({
          since: Date.now(),
          previousScannedAt: monitoringQuery.data?.lastScannedAt ?? null,
        });
      }
      void queryClient.invalidateQueries({
        queryKey: ["monitoring", userId, domainId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["monitoring-history", userId, domainId],
      });
    },
    onError: (err: unknown) => {
      setActionMsg(null);
      setMonitorNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Monitoring action failed.",
      });
    },
  });

  const updateMetaMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/domains/${domainId}`, {
        method: "PATCH",
        body: {
          dnsProvider: dnsProvider.trim() || undefined,
          mailProvider: mailProvider.trim() || undefined,
        },
      }),
    onMutate: () => {
      setActionErr(null);
      setActionMsg(null);
    },
    onSuccess: () => {
      setActionErr(null);
      setActionMsg("Saved.");
      void queryClient.invalidateQueries({
        queryKey: ["domain", userId, domainId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["dns-guidance", domainId],
      });
    },
    onError: (err: unknown) => {
      setActionMsg(null);
      setActionErr(
        err instanceof Error ? err.message : "Failed to update domain.",
      );
    },
  });

  const preflightMutation = useMutation({
    mutationFn: () =>
      apiRequest<Record<string, unknown>>(
        `/domains/${domainId}/monitoring/preflight`,
        { method: "POST" },
      ),
    onMutate: () => {
      setActionErr(null);
      setActionMsg(null);
    },
    onSuccess: (res) => {
      setActionErr(null);
      setPreflightResult(res);
    },
    onError: (err: unknown) => {
      setActionMsg(null);
      setActionErr(
        err instanceof Error ? err.message : "We couldn’t check whether monitoring can start. Please try again.",
      );
    },
  });

  const dom = domainQuery.data;
  const history = historyQuery.data?.items ?? [];

  const detailTabs = [
    ["overview", "Overview"],
    ["dmarc", "Fake-email protection"],
    ["history", "History"],
    ["alerts", "Alerts"],
  ] as const;

  // Keep the active tab in the URL (?tab=) so a tab can be linked to and survives a refresh.
  const selectTab = (key: DomainDetailTab) => {
    setActiveTab(key);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", key);
    window.history.replaceState(null, "", url);
  };


  if (domainQuery.error && !dom) {
    return (
      <div className="space-y-4">
        <Link
          href="/dashboard/domains"
          className="text-body-sm font-medium text-primary hover:underline"
        >
          ← Back to your domains
        </Link>
        <h1 className="text-[22px] font-bold text-on-surface">
          Domain Unavailable
        </h1>
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-body-sm text-on-error-container"
        >
          {domainQuery.error instanceof Error
            ? domainQuery.error.message
            : "Unable to load domain details."}{" "}
          If this domain belongs to another workspace, switch workspace and try
          again.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumbs={[
          { label: "Domains", href: "/dashboard/domains" },
          { label: dom?.name ?? "Domain" },
        ]}
        title={
          dom?.name ??
          (domainQuery.error ? (
            "Domain Unavailable"
          ) : (
            <output>
              <span className="sr-only">Loading domain…</span>
              <Skeleton className="h-8 w-56" />
            </output>
          ))
        }
        mono
        status={dom && <StatusBadge status={dom.isVerified ? "VERIFIED" : "UNVERIFIED"} />}
        actions={
          dom && canEdit ? (
          <Button
            size="sm"
            onClick={() =>
              scanNowMutation.mutate(dom.name, {
                onSuccess: (scan) => router.push(`/dashboard/scans/${scan.scanId}/progress`),
                onError: (error) =>
                  setActionErr(
                    error instanceof Error
                      ? error.message
                      : "Unable to start scan.",
                  ),
              })
            }
            disabled={scanNowMutation.isPending}
          >
            {scanNowMutation.isPending ? "Starting..." : "Scan Now"}
          </Button>
        ) : undefined
        }
      />

      {domainQuery.error && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-body-sm text-on-error-container"
        >
          {domainQuery.error instanceof Error
            ? domainQuery.error.message
            : "Unable to load domain details."}
        </div>
      )}

      {actionErr && (
        <Alert variant="error">{actionErr}</Alert>
      )}
      {actionMsg && (
        <Alert variant="success">{actionMsg}</Alert>
      )}

      <Tabs
        idPrefix="domain"
        label="Domain detail sections"
        items={detailTabs.map(([key, label]) => ({ key, label }))}
        value={activeTab}
        onChange={(key) => selectTab(key as DomainDetailTab)}
      />

      {activeTab === "overview" && (
        <div
          id="domain-panel-overview"
          role="tabpanel"
          aria-labelledby="domain-tab-overview"
          className="space-y-6"
        >
          <VerificationCard
            dom={dom}
            ver={verificationQuery.data}
            challenge={challenge}
            verifyMsg={verifyMsg}
            isIssuing={issueChallenge.isPending}
            isVerifying={verifyNow.isPending}
            onIssueChallenge={() => issueChallenge.mutate()}
            onVerifyNow={() => verifyNow.mutate()}
            canEdit={canEdit}
          />

          <Card>
            <h2 className="text-h3 font-semibold text-on-surface">
              Your providers (optional)
            </h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                updateMetaMutation.mutate();
              }}
              className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end"
            >
              <label className="flex flex-col gap-1.5 text-caption font-semibold text-on-surface-subtle">
                <span>Where you manage your domain</span>
                <Input
                  id="domain-detail-dns-provider"
                  type="text"
                  value={dnsProvider}
                  onChange={(e) => setDnsProvider(e.target.value)}
                  readOnly={!canEdit}
                  placeholder="e.g. GoDaddy or Cloudflare"
                  className="rounded-lg border border-outline bg-surface px-3 py-2 text-body-sm font-normal text-on-surface"
                />
              </label>
              <label className="flex flex-col gap-1.5 text-caption font-semibold text-on-surface-subtle">
                <span>Where you send email from</span>
                <Input
                  id="domain-detail-mail-provider"
                  type="text"
                  value={mailProvider}
                  onChange={(e) => setMailProvider(e.target.value)}
                  readOnly={!canEdit}
                  placeholder="e.g. Google Workspace"
                  className="rounded-lg border border-outline bg-surface px-3 py-2 text-body-sm font-normal text-on-surface"
                />
              </label>
              {canEdit && (
                <Button type="submit" disabled={updateMetaMutation.isPending}>
                  {updateMetaMutation.isPending ? "Saving..." : "Save"}
                </Button>
              )}
            </form>
          </Card>

          <FindingsCard
            findings={findingsQuery.data?.items ?? []}
            isLoading={findingsQuery.isLoading}
            error={findingsQuery.error}
            isFetching={findingsQuery.isFetching}
            page={findingsPage}
            limit={findingsQuery.data?.limit ?? 10}
            total={findingsQuery.data?.total ?? 0}
            onPageChange={setFindingsPage}
          />

          <MonitoringControlCard
            isVerified={Boolean(dom?.isVerified)}
            canEdit={canEdit}
            mon={monitoringQuery.data}
            isLoading={monitoringQuery.isLoading}
            error={monitoringQuery.error}
            isMonitorPending={monitorAction.isPending || pendingCheck !== null}
            isPreflightPending={preflightMutation.isPending}
            preflightResult={preflightResult}
            schedule={monitorSchedule}
            notice={monitorNotice}
            checkInProgress={pendingCheck !== null}
            onScheduleChange={setMonitorSchedule}
            onPreflight={() => preflightMutation.mutate()}
            onMonitorAction={(action) =>
              monitorAction.mutate({ action, schedule: monitorSchedule })
            }
          />

          <AgencyToolsSection domainId={domainId} />
        </div>
      )}

      {activeTab === "history" && (
        <div
          id="domain-panel-history"
          role="tabpanel"
          aria-labelledby="domain-tab-history"
          className="space-y-6"
        >
          {entitlements && !entitlements.lookalikeMonitoring && !monitoringQuery.data?.enabled ? (
            <LookalikeProtectNotice />
          ) : (
            <LookalikeWatchCard
              items={lookalikesQuery.data?.items ?? []}
              canEdit={canEdit}
              isLoading={lookalikesQuery.isLoading}
              error={lookalikesQuery.error}
              isFetching={lookalikesQuery.isFetching}
              page={lookalikesPage}
              limit={lookalikesQuery.data?.limit ?? 10}
              total={lookalikesQuery.data?.total ?? 0}
              isUpdating={lookalikeStatusMutation.isPending}
              onPageChange={setLookalikesPage}
              onStatusChange={(lookalikeId, status) =>
                lookalikeStatusMutation.mutate({ lookalikeId, status })
              }
            />
          )}

          <MonitoringHistoryCard
            history={history}
            chartHistory={historyChartQuery.data?.items}
            chartLoading={historyChartQuery.isLoading}
            chartError={historyChartQuery.isError}
            onChartRetry={() => void historyChartQuery.refetch()}
            error={historyQuery.error}
            isLoading={historyQuery.isLoading}
            isFetching={historyQuery.isFetching}
            page={historyPage}
            limit={historyQuery.data?.limit ?? 20}
            total={historyQuery.data?.total ?? 0}
            onPageChange={setHistoryPage}
          />

          <DomainHealthTimelineCard
            scans={relatedScansQuery.data?.items ?? []}
            isLoading={relatedScansQuery.isLoading}
            onCompareWithPrevious={(baselineScanId, targetScanId) =>
              setComparePair({ baselineScanId, targetScanId })
            }
          />

          <RelatedScansCard
            scans={relatedScansQuery.data?.items ?? []}
            isLoading={relatedScansQuery.isLoading}
            error={relatedScansQuery.error}
            isFetching={relatedScansQuery.isFetching}
            page={scansPage}
            limit={relatedScansQuery.data?.limit ?? 10}
            total={relatedScansQuery.data?.total ?? 0}
            onPageChange={setScansPage}
          />
        </div>
      )}

      {activeTab === "dmarc" && (
        <div
          id="domain-panel-dmarc"
          role="tabpanel"
          aria-labelledby="domain-tab-dmarc"
          className="space-y-6"
        >
          <DmarcReportsPanel
            domainId={domainId}
            domainName={dom?.name ?? ""}
            isVerified={Boolean(dom?.isVerified)}
            canEdit={canEdit}
          />
        </div>
      )}

      {activeTab === "alerts" && (
        <div
          id="domain-panel-alerts"
          role="tabpanel"
          aria-labelledby="domain-tab-alerts"
          className="space-y-3"
        >
          {(() => {
            if (domainAlertsQuery.isLoading) {
              return (
                <Card>
                  <SkeletonRows rows={2} label="Loading domain alerts" />
                </Card>
              );
            }
            const alertItems = domainAlertsQuery.data?.items ?? [];
            if (alertItems.length === 0) {
              return (
                <>
                  <Card>
                    <p className="text-body-sm text-on-surface-muted">
                      No alerts are associated with this domain.
                    </p>
                  </Card>
                  {entitlements && !entitlements.automatedAlerts && <MonitoringProtectNotice />}
                </>
              );
            }
            return alertItems.map((alert) => (
              <Card key={alert.id}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <StatusBadge
                      status={
                        alert.severity === "HIGH" ||
                        alert.severity === "CRITICAL"
                          ? "FAIL"
                          : "WARN"
                      }
                    />
                    <h3 className="mt-2 text-body font-semibold text-on-surface">
                      {alert.title}
                    </h3>
                    <p className="mt-1 text-body-sm text-on-surface-subtle">
                      {alert.body}
                    </p>
                    <p className="mt-2 text-caption text-on-surface-muted">
                      {alertTypeLabel(alert.type)} ·{" "}
                      {alertLifecycleLabel(alert.lifecycleStatus)} ·{" "}
                      {new Date(alert.createdAt).toLocaleString()}
                    </p>
                  </div>
                  {alert.relatedScanId && (
                    <Link
                      href={`/dashboard/scans/${alert.relatedScanId}`}
                      className={getButtonClassName("secondary", "sm")}
                    >
                      View Scan
                    </Link>
                  )}
                </div>
              </Card>
            ));
          })()}
          <Pagination
            page={alertsPage}
            limit={20}
            total={domainAlertsQuery.data?.total ?? 0}
            onPageChange={setAlertsPage}
            isLoading={domainAlertsQuery.isFetching}
          />
        </div>
      )}

      <ScanComparisonDrawer
        open={Boolean(comparePair)}
        baselineScanId={comparePair?.baselineScanId ?? null}
        targetScanId={comparePair?.targetScanId ?? null}
        onSwap={() =>
          setComparePair((prev) =>
            prev
              ? {
                  baselineScanId: prev.targetScanId,
                  targetScanId: prev.baselineScanId,
                }
              : null,
          )
        }
        onClose={() => setComparePair(null)}
      />
    </div>
  );
}

export default function DomainDetailPage() {
  const params = useParams<{ domainId: string }>();
  const domainId = params?.domainId ?? "";

  const user = useCurrentUser();
  return (
    <DomainDetailContent userId={user.id} domainId={domainId} />
  );
}
