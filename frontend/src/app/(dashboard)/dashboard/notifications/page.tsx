"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ALERT_POLL_MS, LIVE_QUERY_OPTIONS, newAlertsMessage } from "@/features/live/polling";
import { useCurrentUser } from '@/features/auth/current-user';
import { StatusBadge } from "@/components/ui/badge";
import { Button, getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ClearFiltersButton } from "@/components/ui/clear-filters-button";
import { Pagination, PaginatedResponse } from "@/components/ui/pagination";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { apiRequest } from "@/lib/api/client";

interface AlertItem {
  id: string;
  domainId?: string | null;
  relatedScanId?: string | null;
  category?: string;
  type: string;
  severity: string;
  lifecycleStatus?: "OPEN" | "ACKNOWLEDGED" | "RESOLVED" | "DISMISSED";
  title: string;
  body: string;
  recommendedAction?: string | null;
  status: string;
  acknowledgedAt?: string | null;
  resolvedAt?: string | null;
  createdAt: string;
}

interface AlertDetail extends AlertItem {
  payload?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
}

interface DeliveryLogItem {
  id: string;
  subject: string;
  channel?: string;
  status: string;
  error: string | null;
  sentAt: string | null;
  createdAt: string;
}

function AlertDetailsBox({
  isLoading,
  error,
  detail,
}: Readonly<{
  isLoading: boolean;
  error: unknown;
  detail: AlertDetail | undefined;
}>) {
  if (isLoading) {
    return (
      <span className="text-on-surface-muted">Loading alert details...</span>
    );
  }
  if (error) {
    return (
      <span className="text-error">
        {error instanceof Error
          ? error.message
          : "Unable to load alert details."}
      </span>
    );
  }
  if (!detail) {
    return null;
  }

  const techData = detail.payload ?? detail.metadata;

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div>
          <span className="font-semibold text-on-surface-muted">
            Severity:{" "}
          </span>
          <span className="font-mono text-on-surface">{detail.severity}</span>
        </div>
        <div>
          <span className="font-semibold text-on-surface-muted">Type: </span>
          <span className="font-mono text-on-surface">{detail.type}</span>
        </div>
        <div>
          <span className="font-semibold text-on-surface-muted">Status: </span>
          <span className="font-mono text-on-surface">
            {detail.lifecycleStatus ?? detail.status}
          </span>
        </div>
      </div>
      {techData && Object.keys(techData).length > 0 && (
        <details className="pt-1">
          <summary className="cursor-pointer font-medium text-primary hover:underline">
            Technical details
          </summary>
          <pre className="mt-2 overflow-x-auto rounded border border-outline bg-surface p-2.5 font-mono text-on-surface-subtle">
            {JSON.stringify(techData, null, 2)}
          </pre>
        </details>
      )}
    </div>
  );
}

function NotificationsContent({ userId }: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const { isViewer } = useActiveWorkspace();
  const [tab, setTab] = useState<"alerts" | "logs">("alerts");
  const [alertStatus, setAlertStatus] = useState("");
  const [alertSeverity, setAlertSeverity] = useState("");
  const [alertPage, setAlertPage] = useState(1);
  const [logPage, setLogPage] = useState(1);
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const alertParams = new URLSearchParams({
    limit: "20",
    page: String(alertPage),
  });
  if (alertStatus) {
    alertParams.set("lifecycleStatus", alertStatus);
  }
  if (alertSeverity) {
    alertParams.set("severity", alertSeverity);
  }

  const alertsQuery = useQuery({
    queryKey: ["alerts", userId, alertStatus, alertSeverity, alertPage],
    queryFn: () =>
      apiRequest<{
        items: AlertItem[];
        total?: number;
        unreadCount?: number;
      }>(
        `/notifications/alerts?${alertParams.toString()}`,
      ),
    refetchInterval: ALERT_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });

  const alertDetailQuery = useQuery({
    queryKey: ["alert-detail", userId, selectedAlertId],
    enabled: Boolean(selectedAlertId),
    queryFn: () =>
      apiRequest<AlertDetail>(`/notifications/alerts/${selectedAlertId}`),
  });

  const logsQuery = useQuery({
    queryKey: ["notification-logs", userId, logPage],
    queryFn: () =>
      apiRequest<PaginatedResponse<DeliveryLogItem>>(
        `/notifications/delivery-logs?page=${logPage}&limit=20`,
      ),
  });

  const alertLifecycleMutation = useMutation({
    mutationFn: ({
      alertId,
      action,
    }: {
      alertId: string;
      action: "acknowledge" | "resolve" | "suppress";
    }) =>
      apiRequest(`/notifications/alerts/${alertId}/${action}`, {
        method: "POST",
      }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ["alerts", userId] });
      void queryClient.invalidateQueries({ queryKey: ["alerts-unread-count", userId] });
      if (selectedAlertId) {
        void queryClient.invalidateQueries({
          queryKey: ["alert-detail", userId, selectedAlertId],
        });
      }
    },
    onError: (err: unknown) => {
      setActionError(
        err instanceof Error ? err.message : "Unable to update alert status.",
      );
    },
  });

  const markAllReadMutation = useMutation({
    mutationFn: () =>
      apiRequest("/notifications/alerts/mark-all-read", {
        method: "POST",
        body: {},
      }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ["alerts", userId] });
      void queryClient.invalidateQueries({ queryKey: ["alerts-unread-count", userId] });
    },
    onError: (err: unknown) => {
      setActionError(
        err instanceof Error ? err.message : "Unable to mark alerts as read.",
      );
    },
  });

  const alerts = alertsQuery.data?.items ?? [];
  const unreadCount = alertsQuery.data?.unreadCount ?? 0;
  // Polite live-region announcement when polling reveals new unread alerts.
  const prevUnreadRef = useRef<number | null>(null);
  const [liveMessage, setLiveMessage] = useState("");
  useEffect(() => {
    if (alertsQuery.data?.unreadCount === undefined) return;
    const current = alertsQuery.data.unreadCount;
    const previous = prevUnreadRef.current;
    prevUnreadRef.current = current;
    if (previous !== null && current > previous) {
      setLiveMessage(newAlertsMessage(current - previous));
    } else if (previous !== null && current < previous) {
      setLiveMessage("");
    }
  }, [alertsQuery.data?.unreadCount]);
  const logs = logsQuery.data?.items ?? [];

  let activeQueryErr: Error | null = null;
  let retryActiveQuery: (() => void) | null = null;
  if (tab === "alerts") {
    activeQueryErr = alertsQuery.error;
    retryActiveQuery = () => {
      void alertsQuery.refetch();
    };
  } else {
    activeQueryErr = logsQuery.error;
    retryActiveQuery = () => {
      void logsQuery.refetch();
    };
  }

  const tabs = [
    ["alerts", "Alerts Feed"],
    ["logs", "Email Delivery History"],
  ] as const;

  const handleTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    let nextIndex = index;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % tabs.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabs.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    const [nextKey] = tabs[nextIndex];
    setTab(nextKey);
    document.getElementById(`notifications-tab-${nextKey}`)?.focus();
  };

  let logsTableBody: React.ReactNode;
  if (logsQuery.isLoading) {
    logsTableBody = (
      <tr>
        <td colSpan={3} className="px-5 py-8 text-center text-on-surface-muted">
          Loading delivery history...
        </td>
      </tr>
    );
  } else if (logs.length === 0) {
    logsTableBody = (
      <tr>
        <td colSpan={3} className="px-5 py-8 text-center text-on-surface-muted">
          No email delivery attempts recorded yet.
        </td>
      </tr>
    );
  } else {
    logsTableBody = logs.map((l) => (
      <tr key={l.id}>
        <td className="px-5 py-3 text-on-surface">
          {l.subject}
          {l.channel && (
            <span className="ml-2 font-mono text-[10px] text-on-surface-muted">
              {l.channel}
            </span>
          )}
          {l.error && <p className="text-[11px] text-error">{l.error}</p>}
        </td>
        <td className="px-5 py-3 font-mono">{l.status}</td>
        <td className="px-5 py-3 text-on-surface-muted">
          {new Date(l.sentAt ?? l.createdAt).toLocaleString()}
        </td>
      </tr>
    ));
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[24px] font-bold sm:text-[28px] text-on-surface">Alerts</h1>
          <p className="mt-1 text-[14px] text-on-surface-subtle">
            Security change alerts and email delivery history for your workspace.
          </p>
        </div>
        {!isViewer && (
          <Link
            href="/dashboard/settings"
            className={getButtonClassName("secondary", "sm")}
          >
            Notification Preferences
          </Link>
        )}
      </div>

      <p role="status" aria-live="polite" aria-atomic="true" className={liveMessage ? "text-[13px] font-medium text-primary" : "sr-only"}>
        {liveMessage}
      </p>

      {(actionError || activeQueryErr) && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-error/30 bg-error-container p-3 text-[13px] font-medium text-on-error-container"
        >
          <span>
            {actionError ??
              (activeQueryErr instanceof Error
                ? activeQueryErr.message
                : "Unable to load notifications data.")}
          </span>
          {activeQueryErr && retryActiveQuery && (
            <Button size="sm" variant="secondary" onClick={retryActiveQuery}>
              Retry
            </Button>
          )}
        </div>
      )}

      <div
        role="tablist"
        aria-label="Notification sections"
        className="flex flex-wrap gap-2 border-b border-outline-subtle pb-2"
      >
        {tabs.map(([key, label], index) => (
          <button
            key={key}
            id={`notifications-tab-${key}`}
            role="tab"
            type="button"
            aria-selected={tab === key}
            aria-controls={`notifications-panel-${key}`}
            tabIndex={tab === key ? 0 : -1}
            onClick={() => setTab(key)}
            onKeyDown={(e) => handleTabKeyDown(e, index)}
            className={`rounded-lg px-3.5 py-2 text-[13px] font-semibold cursor-pointer ${
              tab === key
                ? "bg-primary-container text-on-primary-container"
                : "text-on-surface-subtle hover:bg-surface-muted"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "alerts" && (
        <div
          id="notifications-panel-alerts"
          role="tabpanel"
          aria-labelledby="notifications-tab-alerts"
          className="space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter alerts by status"
                value={alertStatus}
                onChange={(e) => {
                  setAlertStatus(e.target.value);
                  setAlertPage(1);
                }}
                className="rounded-lg border border-outline bg-surface px-3 py-1.5 text-[13px] text-on-surface"
              >
                <option value="">All Alert Statuses</option>
                <option value="OPEN">UNREAD (open)</option>
                <option value="ACKNOWLEDGED">READ (acknowledged)</option>
                <option value="RESOLVED">RESOLVED</option>
                <option value="DISMISSED">DISMISSED</option>
              </select>

              <select
                aria-label="Filter alerts by severity"
                value={alertSeverity}
                onChange={(e) => {
                  setAlertSeverity(e.target.value);
                  setAlertPage(1);
                }}
                className="rounded-lg border border-outline bg-surface px-3 py-1.5 text-[13px] text-on-surface"
              >
                <option value="">All Severities</option>
                <option value="CRITICAL">CRITICAL</option>
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </select>

              {(alertStatus || alertSeverity) && (
                <ClearFiltersButton
                  onClick={() => {
                    setAlertStatus("");
                    setAlertSeverity("");
                    setAlertPage(1);
                  }}
                />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <span
                className="text-[13px] font-semibold text-on-surface"
                data-testid="unread-alert-count"
              >
                {unreadCount} unread
              </span>
              {!isViewer && unreadCount > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={markAllReadMutation.isPending}
                  onClick={() => markAllReadMutation.mutate()}
                >
                  Mark all as read
                </Button>
              )}
              <Pagination
                page={alertPage}
                limit={20}
                total={alertsQuery.data?.total ?? 0}
                onPageChange={setAlertPage}
              />
            </div>
          </div>

          {alerts.length === 0 ? (
            <Card>
              <p className="text-[14px] text-on-surface-muted">
                No alerts recorded yet.
              </p>
            </Card>
          ) : (
            alerts.map((a) => {
              const isSelected = selectedAlertId === a.id;
              const lifecycle = a.lifecycleStatus ?? "OPEN";
              return (
                <Card key={a.id} className="space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2">
                        <StatusBadge
                          status={
                            a.severity === "CRITICAL" || a.severity === "HIGH"
                              ? "FAIL"
                              : "WARN"
                          }
                        />
                        <span className="font-mono text-[11px] font-semibold text-on-surface-muted">
                          {a.category ? `${a.category} · ` : ""}
                          {a.type} ·{" "}
                          {lifecycle === "OPEN"
                            ? "UNREAD"
                            : lifecycle === "ACKNOWLEDGED"
                              ? "READ"
                              : lifecycle}
                        </span>
                      </div>
                      <h3 className="mt-1.5 text-[15px] font-semibold text-on-surface">
                        {a.title}
                      </h3>
                      <p className="mt-0.5 text-[13px] text-on-surface-subtle">
                        {a.body}
                      </p>
                      {a.recommendedAction && (
                        <p className="mt-1 text-[12px] text-on-surface-muted">
                          <strong>Recommended:</strong> {a.recommendedAction}
                        </p>
                      )}
                      <p className="mt-1 text-[11px] text-on-surface-muted">
                        {new Date(a.createdAt).toLocaleString()}
                      </p>
                      {(a.relatedScanId || a.domainId) && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-2">
                          {a.relatedScanId && (
                            <>
                              {!isViewer && (
                                <Link
                                  href={`/dashboard/fix-wizard/${a.relatedScanId}`}
                                  className={getButtonClassName("primary", "sm")}
                                >
                                  Fix Wizard
                                </Link>
                              )}
                              <Link
                                href={`/dashboard/scans/${a.relatedScanId}`}
                                className={getButtonClassName(
                                  "secondary",
                                  "sm",
                                )}
                              >
                                View Report
                              </Link>
                            </>
                          )}
                          {a.domainId && (
                            <Link
                              href={`/dashboard/domains/${a.domainId}`}
                              className={getButtonClassName("secondary", "sm")}
                            >
                              Domain Details
                            </Link>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          setSelectedAlertId(isSelected ? null : a.id)
                        }
                      >
                        {isSelected ? "Hide Details" : "Details"}
                      </Button>
                      {!isViewer && lifecycle === "OPEN" && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={alertLifecycleMutation.isPending}
                          onClick={() =>
                            alertLifecycleMutation.mutate({
                              alertId: a.id,
                              action: "acknowledge",
                            })
                          }
                        >
                          Mark as read
                        </Button>
                      )}
                      {!isViewer &&
                        lifecycle !== "RESOLVED" &&
                        lifecycle !== "DISMISSED" && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={alertLifecycleMutation.isPending}
                            onClick={() =>
                              alertLifecycleMutation.mutate({
                                alertId: a.id,
                                action: "resolve",
                              })
                            }
                          >
                            Resolve
                          </Button>
                        )}
                      {!isViewer &&
                        a.status !== "SUPPRESSED" &&
                        lifecycle !== "DISMISSED" && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={alertLifecycleMutation.isPending}
                            onClick={() =>
                              alertLifecycleMutation.mutate({
                                alertId: a.id,
                                action: "suppress",
                              })
                            }
                          >
                            Dismiss
                          </Button>
                        )}
                    </div>
                  </div>

                  {isSelected && (
                    <div className="rounded-lg border border-outline-subtle bg-surface-subtle p-3 text-[12px]">
                      <AlertDetailsBox
                        isLoading={alertDetailQuery.isLoading}
                        error={alertDetailQuery.error}
                        detail={alertDetailQuery.data}
                      />
                    </div>
                  )}
                </Card>
              );
            })
          )}
        </div>
      )}

      {tab === "logs" && (
        <div
          id="notifications-panel-logs"
          role="tabpanel"
          aria-labelledby="notifications-tab-logs"
        >
          <Card className="p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="responsive-table w-full text-left text-[13px]">
                <thead className="border-b border-outline-subtle bg-surface-subtle text-[11px] font-semibold uppercase text-on-surface-muted">
                  <tr>
                    <th className="px-5 py-3">Subject</th>
                    <th className="px-5 py-3">Status</th>
                    <th className="px-5 py-3">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-subtle">
                  {logsTableBody}
                </tbody>
              </table>
            </div>
            <Pagination
              page={logPage}
              limit={20}
              total={logsQuery.data?.total ?? 0}
              onPageChange={setLogPage}
              isLoading={logsQuery.isFetching}
            />
          </Card>
        </div>
      )}
    </div>
  );
}

export default function NotificationsPage() {
  const user = useCurrentUser();
  return (
    <NotificationsContent userId={user.id} />
  );
}
