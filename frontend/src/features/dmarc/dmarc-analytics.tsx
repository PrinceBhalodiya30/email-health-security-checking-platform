"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ChartFrame } from "@/components/ui/chart-frame";
import { SkeletonRows } from "@/components/ui/skeleton";
import { apiRequest } from "@/lib/api/client";

export type AnalyticsWindow = 7 | 30 | 90;
const WINDOWS: AnalyticsWindow[] = [7, 30, 90];

interface SourceRow {
  name: string;
  classification: "IDENTIFIED" | "UNKNOWN" | "UNVERIFIED";
  status: string;
  sourceIps: string[];
  reverseDns: string[];
  messages: number;
  failingMessages: number;
  receiverDecisions: { NONE: number; QUARANTINE: number; REJECT: number };
}

interface DayPoint {
  date: string;
  totalMessages: number;
  dmarcPassMessages: number;
  dmarcFailMessages: number;
  unknownSenderMessages: number;
  blockedSenderMessages: number;
  dmarcPassRate: number | null;
  topFailingSources: Array<{ name: string; messages: number }>;
}

export interface DmarcAnalytics {
  windowDays: AnalyticsWindow;
  totals: {
    totalMessages: number;
    dmarcPassMessages: number;
    dmarcFailMessages: number;
    dmarcPassRate: number | null;
  };
  points: DayPoint[];
  failingSources: SourceRow[];
  unknownSenders: SourceRow[];
}

const CHART_HEIGHT = 140;

function formatDay(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function SourceTable({
  title,
  empty,
  rows,
  showFailing,
}: Readonly<{
  title: string;
  empty: string;
  rows: SourceRow[];
  showFailing: boolean;
}>) {
  return (
    <div>
      <h3 className="text-body-sm font-semibold text-on-surface">{title}</h3>
      {rows.length === 0 ? (
        <p className="mt-2 text-caption text-on-surface-muted">{empty}</p>
      ) : (
        <ul className="mt-2 divide-y divide-outline-subtle">
          {rows.map((row) => (
            <li key={`${row.name}-${row.sourceIps.join(",")}`} className="py-2 text-caption">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-semibold text-on-surface">{row.name}</span>
                <span className="text-on-surface-muted">
                  {showFailing
                    ? `${row.failingMessages.toLocaleString()} failing of ${row.messages.toLocaleString()}`
                    : `${row.messages.toLocaleString()} messages`}
                </span>
              </div>
              <p className="mt-0.5 break-all text-on-surface-muted">
                {row.reverseDns[0] ? `${row.reverseDns[0]} · ` : ""}
                {row.sourceIps.join(", ")}
                {row.status === "BLOCKED" ? " · marked as spoofing" : ""}
              </p>
              <p className="mt-0.5 text-on-surface-muted">
                Receiver action: {row.receiverDecisions.NONE} delivered ·{" "}
                {row.receiverDecisions.QUARANTINE} quarantined ·{" "}
                {row.receiverDecisions.REJECT} rejected
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function DmarcAnalyticsCard({ domainId }: Readonly<{ domainId: string }>) {
  const [windowDays, setWindowDays] = useState<AnalyticsWindow>(30);
  const [selected, setSelected] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["dmarc-analytics", domainId, windowDays],
    queryFn: () =>
      apiRequest<DmarcAnalytics>(
        `/domains/${domainId}/dmarc/analytics?days=${windowDays}`,
      ),
  });
  const data = query.data;
  const max = data ? Math.max(1, ...data.points.map((p) => p.totalMessages)) : 1;
  const active = data?.points.find((p) => p.date === selected) ?? null;
  const barWidth = data ? 100 / data.points.length : 0;

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-h3 font-semibold text-on-surface">DMARC analytics</h2>
        <div role="group" aria-label="Time range" className="flex gap-1">
          {WINDOWS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={windowDays === value}
              onClick={() => {
                setWindowDays(value);
                setSelected(null);
              }}
              className={`rounded-md border px-3 py-1 text-caption font-semibold ${
                windowDays === value
                  ? "border-primary bg-primary text-on-primary"
                  : "border-outline text-on-surface-muted hover:text-on-surface"
              }`}
            >
              {value} days
            </button>
          ))}
        </div>
      </div>

      {query.isLoading && (
        <div className="mt-4">
          <SkeletonRows rows={3} label="Loading analytics" />
        </div>
      )}
      {query.isError && (
        <Alert
          variant="error"
          className="mt-4"
          action={
            <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
              Retry
            </Button>
          }
        >
          Could not load DMARC analytics.
        </Alert>
      )}
      {data && data.totals.totalMessages === 0 && (
        <p className="mt-4 text-body-sm text-on-surface-muted">
          No DMARC report data in the last {windowDays} days.
        </p>
      )}
      {data && data.totals.totalMessages > 0 && (
        <div className="mt-4 space-y-5">
          <p className="text-body-sm text-on-surface-subtle">
            <strong className="text-on-surface">
              {data.totals.dmarcPassRate ?? "—"}%
            </strong>{" "}
            pass rate · {data.totals.totalMessages.toLocaleString()} messages ·{" "}
            <span className="text-error">
              {data.totals.dmarcFailMessages.toLocaleString()} failing
            </span>
          </p>

          <ChartFrame
            caption={`Daily DMARC pass and fail message counts, last ${windowDays} days`}
            columns={["Date", "Total messages", "DMARC pass", "DMARC fail"]}
            rows={data.points.map((p) => [p.date, p.totalMessages, p.dmarcPassMessages, p.dmarcFailMessages])}
          >
            <svg
              viewBox={`0 0 100 ${CHART_HEIGHT}`}
              preserveAspectRatio="none"
              className="h-36 w-full"
              role="group"
              aria-label={`Daily DMARC pass and fail volume for the last ${windowDays} days. Each bar is a focusable day.`}
            >
              {data.points.map((point, index) => {
                const passH = (point.dmarcPassMessages / max) * (CHART_HEIGHT - 4);
                const failH = (point.dmarcFailMessages / max) * (CHART_HEIGHT - 4);
                const x = index * barWidth;
                const w = Math.max(barWidth - 0.4, 0.2);
                const isActive = selected === point.date;
                return (
                  <g key={point.date} opacity={selected && !isActive ? 0.45 : 1}>
                    <rect
                      x={x}
                      y={CHART_HEIGHT - passH}
                      width={w}
                      height={passH}
                      className="fill-pass"
                    />
                    <rect
                      x={x}
                      y={CHART_HEIGHT - passH - failH}
                      width={w}
                      height={failH}
                      className="fill-error"
                    />
                    {/* Full-height hit area: hover, click and keyboard focus select the day. */}
                    <rect
                      x={x}
                      y={0}
                      width={barWidth}
                      height={CHART_HEIGHT}
                      fill="transparent"
                      tabIndex={0}
                      role="button"
                      aria-label={`${formatDay(point.date)}: ${point.totalMessages} messages, ${point.dmarcFailMessages} failing`}
                      onMouseEnter={() => setSelected(point.date)}
                      onFocus={() => setSelected(point.date)}
                      onClick={() => setSelected(point.date)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setSelected(point.date);
                        }
                      }}
                    />
                  </g>
                );
              })}
            </svg>
            <div className="mt-1 flex justify-between text-caption text-on-surface-muted">
              <span>{formatDay(data.points[0].date)}</span>
              <span className="flex gap-3">
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-sm bg-pass" /> Pass
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-sm bg-error" /> Fail
                </span>
              </span>
              <span>{formatDay(data.points.at(-1)!.date)}</span>
            </div>
          </ChartFrame>

          <div
            aria-live="polite"
            className="min-h-16 rounded-lg border border-outline-subtle bg-surface-subtle px-3 py-2 text-caption"
          >
            {active ? (
              <>
                <p className="font-semibold text-on-surface">
                  {formatDay(active.date)} · {active.totalMessages.toLocaleString()} messages ·{" "}
                  {active.dmarcPassRate === null ? "no data" : `${active.dmarcPassRate}% pass`}
                </p>
                <p className="mt-1 text-on-surface-muted">
                  {active.dmarcPassMessages.toLocaleString()} passing ·{" "}
                  {active.dmarcFailMessages.toLocaleString()} failing ·{" "}
                  {active.unknownSenderMessages.toLocaleString()} from unknown senders
                  {active.blockedSenderMessages > 0
                    ? ` · ${active.blockedSenderMessages.toLocaleString()} from blocked senders`
                    : ""}
                </p>
                {active.topFailingSources.length > 0 && (
                  <ul className="mt-1 text-on-surface-muted">
                    {active.topFailingSources.map((source) => (
                      <li key={source.name}>
                        {source.name}: {source.messages.toLocaleString()} failing
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <p className="text-on-surface-muted">
                Hover, tap or focus a bar to see that day&apos;s details.
              </p>
            )}
          </div>

          <div className="grid gap-6 md:grid-cols-2">
            <SourceTable
              title="Failing emails by source"
              empty="No failing mail in this period."
              rows={data.failingSources}
              showFailing
            />
            <SourceTable
              title="Unknown senders"
              empty="No unknown senders in this period."
              rows={data.unknownSenders}
              showFailing={false}
            />
          </div>
        </div>
      )}
    </Card>
  );
}
