"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { DashboardShell } from "@/components/layout/dashboard-shell";
import { StatusBadge } from "@/components/ui/badge";
import { Button, getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ClearFiltersButton } from "@/components/ui/clear-filters-button";
import { Pagination, PaginatedResponse } from "@/components/ui/pagination";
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

interface NotificationPreferences {
  emailEnabled: boolean;
  criticalAlerts: boolean;
  warningAlerts: boolean;
  dailySummary: boolean;
  weeklySummary: boolean;
  slackEnabled: boolean;
  teamsEnabled: boolean;
  slackConfigured: boolean;
  teamsConfigured: boolean;
  slackWebhookUrl?: string;
  teamsWebhookUrl?: string;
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
  const [tab, setTab] = useState<"alerts" | "preferences" | "logs">("alerts");
  const [alertStatus, setAlertStatus] = useState("");
  const [alertSeverity, setAlertSeverity] = useState("");
  const [alertPage, setAlertPage] = useState(1);
  const [logPage, setLogPage] = useState(1);
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [prefsSavedMsg, setPrefsSavedMsg] = useState<string | null>(null);
  const [slackWebhookUrl, setSlackWebhookUrl] = useState("");
  const [teamsWebhookUrl, setTeamsWebhookUrl] = useState("");

  const alertParams = new URLSearchParams({
    limit: "20",
    page: String(alertPage),
  });
  if (alertStatus) {
    alertParams.set("status", alertStatus);
  }
  if (alertSeverity) {
    alertParams.set("severity", alertSeverity);
  }

  const alertsQuery = useQuery({
    queryKey: ["alerts", userId, alertStatus, alertSeverity, alertPage],
    queryFn: () =>
      apiRequest<{ items: AlertItem[]; total?: number }>(
        `/notifications/alerts?${alertParams.toString()}`,
      ),
  });

  const alertDetailQuery = useQuery({
    queryKey: ["alert-detail", userId, selectedAlertId],
    enabled: Boolean(selectedAlertId),
    queryFn: () =>
      apiRequest<AlertDetail>(`/notifications/alerts/${selectedAlertId}`),
  });

  const prefsQuery = useQuery({
    queryKey: ["notification-prefs", userId],
    queryFn: () =>
      apiRequest<NotificationPreferences>("/notifications/preferences"),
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

  const updatePrefMutation = useMutation({
    mutationFn: (patch: Partial<NotificationPreferences>) =>
      apiRequest("/notifications/preferences", {
        method: "PATCH",
        body: patch,
      }),
    onSuccess: () => {
      setActionError(null);
      setPrefsSavedMsg("Notification preferences saved.");
      setTimeout(() => setPrefsSavedMsg(null), 3000);
      void queryClient.invalidateQueries({
        queryKey: ["notification-prefs", userId],
      });
    },
    onError: (err: unknown) => {
      setPrefsSavedMsg(null);
      setActionError(
        err instanceof Error
          ? err.message
          : "Unable to update notification preferences.",
      );
    },
  });

  const sendTestMutation = useMutation({
    mutationFn: (channel: "SLACK" | "TEAMS") =>
      apiRequest<{ sent: true; channel: "SLACK" | "TEAMS" }>(
        "/notifications/test-alert",
        {
          method: "POST",
          body: { channel },
        },
      ),
    onSuccess: (res) => {
      setActionError(null);
      setPrefsSavedMsg(`${res.channel} test alert sent.`);
      setTimeout(() => setPrefsSavedMsg(null), 3000);
    },
    onError: (err: unknown) => {
      setActionError(
        err instanceof Error ? err.message : "Unable to send test alert.",
      );
    },
  });

  const alerts = alertsQuery.data?.items ?? [];
  const prefs = prefsQuery.data;
  const logs = logsQuery.data?.items ?? [];

  let activeQueryErr: Error | null = null;
  let retryActiveQuery: (() => void) | null = null;
  if (tab === "alerts") {
    activeQueryErr = alertsQuery.error;
    retryActiveQuery = () => {
      void alertsQuery.refetch();
    };
  } else if (tab === "preferences") {
    activeQueryErr = prefsQuery.error;
    retryActiveQuery = () => {
      void prefsQuery.refetch();
    };
  } else {
    activeQueryErr = logsQuery.error;
    retryActiveQuery = () => {
      void logsQuery.refetch();
    };
  }

  const tabs = [
    ["alerts", "Alerts Feed"],
    ["preferences", "Preferences"],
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

  let preferencesBody: React.ReactNode = null;
  if (prefsQuery.isLoading) {
    preferencesBody = (
      <p className="text-[13px] text-on-surface-muted">
        Loading notification preferences...
      </p>
    );
  } else if (prefs) {
    const preferenceFields = [
      ["emailEnabled", "Email Notifications Enabled"],
      ["criticalAlerts", "Critical & High Security Alerts"],
      ["warningAlerts", "Warning & Configuration Drift Alerts"],
      ["dailySummary", "Daily Monitoring Summary"],
      ["weeklySummary", "Weekly Posture Digest"],
      ["slackEnabled", "Slack Notifications"],
      ["teamsEnabled", "Microsoft Teams Notifications"],
    ] as const;

    preferencesBody = (
      <>
        {preferenceFields.map(([field, label]) => (
          <label
            key={field}
            className="flex items-center justify-between rounded-lg border border-outline-subtle px-4 py-3 cursor-pointer"
          >
            <span className="text-[14px] font-medium text-on-surface">
              {label}
            </span>
            <input
              type="checkbox"
              checked={prefs[field]}
              onChange={(e) =>
                updatePrefMutation.mutate({ [field]: e.target.checked })
              }
              className="h-4 w-4 accent-primary"
            />
          </label>
        ))}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-2 rounded-lg border border-outline-subtle p-4">
            <p className="text-[13px] font-semibold text-on-surface">Slack</p>
            <p className="text-[12px] text-on-surface-muted">
              {prefs.slackConfigured
                ? "Webhook configured"
                : "Webhook not configured"}
            </p>
            <input
              type="url"
              value={slackWebhookUrl}
              onChange={(e) => setSlackWebhookUrl(e.target.value)}
              placeholder="https://hooks.slack.com/services/..."
              className="w-full rounded-lg border border-outline bg-surface px-3 py-2 text-[12px] text-on-surface"
            />
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={!slackWebhookUrl || updatePrefMutation.isPending}
                onClick={() =>
                  updatePrefMutation.mutate({
                    slackWebhookUrl,
                    slackEnabled: true,
                  })
                }
              >
                Save Slack
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={!prefs.slackConfigured || sendTestMutation.isPending}
                onClick={() => sendTestMutation.mutate("SLACK")}
              >
                Send Test
              </Button>
            </div>
          </div>
          <div className="space-y-2 rounded-lg border border-outline-subtle p-4">
            <p className="text-[13px] font-semibold text-on-surface">
              Microsoft Teams
            </p>
            <p className="text-[12px] text-on-surface-muted">
              {prefs.teamsConfigured
                ? "Webhook configured"
                : "Webhook not configured"}
            </p>
            <input
              type="url"
              value={teamsWebhookUrl}
              onChange={(e) => setTeamsWebhookUrl(e.target.value)}
              placeholder="https://...webhook.office.com/..."
              className="w-full rounded-lg border border-outline bg-surface px-3 py-2 text-[12px] text-on-surface"
            />
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={!teamsWebhookUrl || updatePrefMutation.isPending}
                onClick={() =>
                  updatePrefMutation.mutate({
                    teamsWebhookUrl,
                    teamsEnabled: true,
                  })
                }
              >
                Save Teams
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={!prefs.teamsConfigured || sendTestMutation.isPending}
                onClick={() => sendTestMutation.mutate("TEAMS")}
              >
                Send Test
              </Button>
            </div>
          </div>
        </div>
      </>
    );
  }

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
      <div>
        <h1 className="text-[28px] font-bold text-on-surface">
          Alerts &amp; Notifications
        </h1>
        <p className="mt-1 text-[14px] text-on-surface-subtle">
          Security change alerts, email delivery logs, and notification
          preferences for your account.
        </p>
      </div>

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
                <option value="PENDING">PENDING</option>
                <option value="SENT">SENT</option>
                <option value="FAILED">FAILED</option>
                <option value="SUPPRESSED">SUPPRESSED</option>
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

            <Pagination
              page={alertPage}
              limit={20}
              total={alertsQuery.data?.total ?? 0}
              onPageChange={setAlertPage}
            />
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
                          {a.type} · {lifecycle}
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
                              <Link
                                href={`/dashboard/fix-wizard/${a.relatedScanId}`}
                                className={getButtonClassName("primary", "sm")}
                              >
                                Fix Wizard
                              </Link>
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
                      {lifecycle === "OPEN" && (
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
                          Acknowledge
                        </Button>
                      )}
                      {lifecycle !== "RESOLVED" &&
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
                      {a.status !== "SUPPRESSED" &&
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

      {tab === "preferences" && (
        <div
          id="notifications-panel-preferences"
          role="tabpanel"
          aria-labelledby="notifications-tab-preferences"
        >
          <Card className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[16px] font-semibold text-on-surface">
                Email Alert Preferences
              </h2>
              {prefsSavedMsg && (
                <span
                  role="status"
                  aria-live="polite"
                  className="text-[12px] font-semibold text-on-pass-container"
                >
                  {prefsSavedMsg}
                </span>
              )}
            </div>
            {preferencesBody}
          </Card>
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
              <table className="w-full text-left text-[13px]">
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
  return (
    <DashboardShell>
      {({ user }) => <NotificationsContent userId={user.id} />}
    </DashboardShell>
  );
}
