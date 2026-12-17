"use client";

import { DataTable, type DataTableColumn } from '@/components/ui/data-table';
import { DateCell } from '@/components/ui/table-cells';
import { Tabs } from '@/components/ui/tabs';
import { EmptyState } from '@/components/ui/empty-state';
import { BellOff } from 'lucide-react';
import { PageHeader } from '@/components/ui/page-header';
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
import { useEntitlements } from "@/features/billing/use-billing";
import { ProtectRequiredNotice } from "@/features/billing/components/protect-required-notice";
import { apiRequest } from "@/lib/api/client";
import { Select } from '@/components/ui/field';
import { SkeletonRows } from '@/components/ui/skeleton';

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
      <SkeletonRows rows={1} label="Loading alert details" />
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
  const { isViewer, activeWorkspace } = useActiveWorkspace();
  const entitlements = useEntitlements(activeWorkspace?.id).data;
  const [tab, setTab] = useState<"alerts" | "logs">("alerts");
  const [alertStatus, setAlertStatus] = useState("");
  const [alertSeverity, setAlertSeverity] = useState("");
  const [alertPage, setAlertPage] = useState(1);
  const [logPage, setLogPage] = useState(1);
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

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

  const bulkAcknowledgeMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      const results = await Promise.allSettled(
        ids.map((id) =>
          apiRequest(`/notifications/alerts/${id}/acknowledge`, { method: "POST" }),
        ),
      );
      const failed = results.filter((r) => r.status === "rejected").length;
      if (failed > 0) {
        throw new Error(`${failed} of ${ids.length} alerts could not be acknowledged.`);
      }
    },
    onSettled: () => {
      setSelectedIds(new Set());
      void queryClient.invalidateQueries({ queryKey: ["alerts", userId] });
      void queryClient.invalidateQueries({ queryKey: ["alerts-unread-count", userId] });
    },
    onSuccess: () => setActionError(null),
    onError: (err: unknown) => {
      setActionError(err instanceof Error ? err.message : "Unable to acknowledge alerts.");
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
  const openAlertIds = alerts
    .filter((a) => (a.lifecycleStatus ?? "OPEN") === "OPEN")
    .map((a) => a.id);
  const selectedOpenIds = openAlertIds.filter((id) => selectedIds.has(id));
  const toggleSelected = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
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

  const logColumns: DataTableColumn<(typeof logs)[number]>[] = [
    {
      id: 'subject',
      header: 'Subject',
      primary: true,
      className: 'text-on-surface',
      cell: (l) => (
        <div>
          <p className="break-words font-medium">
            {l.subject}
            {l.channel && <span className="ml-2 font-mono text-caption font-normal text-on-surface-muted">{l.channel}</span>}
          </p>
          {l.error && <p className="break-words text-caption font-normal text-error">{l.error}</p>}
        </div>
      ),
    },
    { id: 'status', header: 'Status', cell: (l) => <StatusBadge status={l.status} /> },
    {
      id: 'time',
      header: 'Timestamp',
      align: 'right',
      cell: (l) => <DateCell value={l.sentAt ?? l.createdAt} />,
    },
  ];

  // Free workspaces with no alerts reach this page only by URL: explain what Protect adds instead
  // of showing an empty feed.
  const noAlertsYet =
    alertsQuery.data !== undefined &&
    (alertsQuery.data.total ?? alertsQuery.data.items.length) === 0 &&
    !alertStatus &&
    !alertSeverity;
  if (entitlements && !entitlements.automatedAlerts && noAlertsYet) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Alerts"
          description="Security change alerts for your workspace."
        />
        <ProtectRequiredNotice
          workspaceId={activeWorkspace?.id}
          feature="Automated security alerts"
          benefit="Protect watches your domains and emails you when SPF, DKIM, DMARC or other records change."
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageHeader
        title="Alerts"
        description="Security change alerts and email delivery history for your workspace."
      />
        {!isViewer && (
          <Link
            href="/dashboard/settings"
            className={getButtonClassName("secondary", "sm")}
          >
            Notification Preferences
          </Link>
        )}
      </div>

      <p role="status" aria-live="polite" aria-atomic="true" className={liveMessage ? "text-body-sm font-medium text-primary" : "sr-only"}>
        {liveMessage}
      </p>

      {(actionError || activeQueryErr) && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-error/30 bg-error-container p-3 text-body-sm font-medium text-on-error-container"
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

      <Tabs
        idPrefix="notifications"
        label="Notification sections"
        items={tabs.map(([key, label]) => ({ key, label }))}
        value={tab}
        onChange={(key) => setTab(key as "alerts" | "logs")}
      />

      {tab === "alerts" && (
        <div
          id="notifications-panel-alerts"
          role="tabpanel"
          aria-labelledby="notifications-tab-alerts"
          className="space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Select
                aria-label="Filter alerts by status"
                value={alertStatus}
                onChange={(e) => {
                  setAlertStatus(e.target.value);
                  setAlertPage(1);
                }}
                className="w-auto rounded-lg border border-outline bg-surface px-3 py-1.5 text-body-sm text-on-surface"
              >
                <option value="">All Alert Statuses</option>
                <option value="OPEN">UNREAD (open)</option>
                <option value="ACKNOWLEDGED">READ (acknowledged)</option>
                <option value="RESOLVED">RESOLVED</option>
                <option value="DISMISSED">DISMISSED</option>
              </Select>

              <Select
                aria-label="Filter alerts by severity"
                value={alertSeverity}
                onChange={(e) => {
                  setAlertSeverity(e.target.value);
                  setAlertPage(1);
                }}
                className="w-auto rounded-lg border border-outline bg-surface px-3 py-1.5 text-body-sm text-on-surface"
              >
                <option value="">All Severities</option>
                <option value="CRITICAL">CRITICAL</option>
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </Select>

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
                className="text-body-sm font-semibold text-on-surface"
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

          {!isViewer && openAlertIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-outline-subtle bg-surface-subtle px-3 py-2">
              <label className="flex items-center gap-2 text-body-sm text-on-surface">
                <input
                  type="checkbox"
                  checked={selectedOpenIds.length === openAlertIds.length}
                  onChange={(e) =>
                    setSelectedIds(e.target.checked ? new Set(openAlertIds) : new Set())
                  }
                />
                Select all unread on this page
              </label>
              <Button
                size="sm"
                variant="secondary"
                disabled={selectedOpenIds.length === 0 || bulkAcknowledgeMutation.isPending}
                onClick={() => bulkAcknowledgeMutation.mutate(selectedOpenIds)}
              >
                Mark selected as read ({selectedOpenIds.length})
              </Button>
            </div>
          )}

          {alerts.length === 0 ? (
            <Card>
              <EmptyState
                icon={BellOff}
                title="No alerts yet"
                description="Alerts appear here when monitoring detects a change in a verified domain's DNS or security records."
                action={
                  <Link href="/dashboard/domains" className={getButtonClassName("secondary", "sm")}>
                    Review monitored domains
                  </Link>
                }
              />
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
                        {!isViewer && lifecycle === "OPEN" && (
                          <input
                            type="checkbox"
                            aria-label={`Select alert: ${a.title}`}
                            checked={selectedIds.has(a.id)}
                            onChange={() => toggleSelected(a.id)}
                          />
                        )}
                        <StatusBadge
                          status={
                            a.severity === "CRITICAL" || a.severity === "HIGH"
                              ? "FAIL"
                              : "WARN"
                          }
                        />
                        <span className="font-mono text-caption font-semibold text-on-surface-muted">
                          {a.category ? `${a.category} · ` : ""}
                          {a.type} ·{" "}
                          {lifecycle === "OPEN"
                            ? "UNREAD"
                            : lifecycle === "ACKNOWLEDGED"
                              ? "READ"
                              : lifecycle}
                        </span>
                      </div>
                      <h3 className="mt-1.5 text-body font-semibold text-on-surface">
                        {a.title}
                      </h3>
                      <p className="mt-0.5 text-body-sm text-on-surface-subtle">
                        {a.body}
                      </p>
                      {a.recommendedAction && (
                        <p className="mt-1 text-caption text-on-surface-muted">
                          <strong>Recommended:</strong> {a.recommendedAction}
                        </p>
                      )}
                      <p className="mt-1 text-caption text-on-surface-muted">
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
                    <div className="rounded-lg border border-outline-subtle bg-surface-subtle p-3 text-caption">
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
          <Card className="overflow-hidden" padding="none">
            <DataTable
              caption="Email delivery history"
              columns={logColumns}
              rows={logs}
              getRowKey={(l) => l.id}
              isLoading={logsQuery.isLoading}
              loadingLabel="Loading delivery history"
              emptyTitle="No email delivery attempts yet"
              emptyDescription="Emails sent for your alerts will be listed here with their delivery status."
            />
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
