'use client';

import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { SkeletonRows } from '@/components/ui/skeleton';
import { apiRequest } from '@/lib/api/client';

interface AbuseOverviewResponse {
  windowHours: number;
  anonymousScansCount: number;
  anonymousFailedCount: number;
  topIpHashes: Array<{ ipHash: string; scanCount: number }>;
  topDomains: Array<{ domain: string; scanCount: number }>;
  recentSecurityEvents: Array<{
    id: string;
    action: string;
    actorIpHash: string | null;
    details: unknown;
    createdAt: string;
  }>;
}

function formatDetails(details: unknown): string | null {
  if (details === null || details === undefined) return null;
  if (typeof details === 'string') return details.trim() || null;
  try {
    const text = JSON.stringify(details, null, 2);
    return text === '{}' || text === '[]' ? null : text;
  } catch {
    return null;
  }
}

function AdminAbuseContent() {
  const [windowHours, setWindowHours] = useState<24 | 168>(24);

  const abuseQuery = useQuery({
    queryKey: ['admin-abuse', windowHours],
    queryFn: () =>
      apiRequest<AbuseOverviewResponse>(
        `/admin/abuse?windowHours=${windowHours}`,
      ),
  });

  const data = abuseQuery.data;
  // Only show figures / empty states once data has genuinely loaded (no flash under the skeleton).
  const ready = !abuseQuery.isLoading && !abuseQuery.error && data !== undefined;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-body-sm text-on-surface-muted">
          Anonymous scan volume, hashed IP activity (no raw IPs), and
          auth/policy security events.
        </p>
        <div className="flex items-center gap-2.5">
          <div className="inline-flex rounded-full border border-outline-subtle bg-surface p-1">
            {([24, 168] as const).map((h) => (
              <button
                key={h}
                type="button"
                aria-pressed={windowHours === h}
                onClick={() => setWindowHours(h)}
                className={`cursor-pointer rounded-full px-3 py-1 text-caption font-semibold ${
                  windowHours === h
                    ? 'bg-primary text-on-primary'
                    : 'text-on-surface-muted hover:text-on-surface'
                }`}
              >
                {h === 24 ? '24h' : '7d'}
              </button>
            ))}
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void abuseQuery.refetch()}
            disabled={abuseQuery.isFetching}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </Button>
        </div>
      </div>

      {abuseQuery.isLoading && (
        <SkeletonRows rows={3} label="Loading abuse overview" />
      )}

      {abuseQuery.error && (
        <Alert
          variant="error"
          action={
            <Button size="sm" variant="secondary" onClick={() => void abuseQuery.refetch()}>
              Retry
            </Button>
          }
        >
          {abuseQuery.error instanceof Error
            ? abuseQuery.error.message
            : 'Unable to load abuse overview.'}
        </Alert>
      )}

      {ready && (
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
            Anonymous Scans ({windowHours === 24 ? '24h' : '7d'})
          </p>
          <p className="mt-1 font-display text-[28px] font-bold text-on-surface">
            {data?.anonymousScansCount ?? '—'}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
            Failed Anonymous Scans
          </p>
          <p className="mt-1 font-display text-[28px] font-bold text-error">
            {data?.anonymousFailedCount ?? '—'}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
            Auth / Policy Events (latest 20)
          </p>
          <p className="mt-1 font-display text-[28px] font-bold text-on-warn-container">
            {data?.recentSecurityEvents.length ?? '—'}
          </p>
        </Card>
      </div>
      )}

      {ready && (
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card className="space-y-3">
          <h2 className="text-h3 font-semibold text-on-surface">
            Top Requester IP Hashes (HMAC-SHA256)
          </h2>
          {(data?.topIpHashes ?? []).length === 0 ? (
            <p className="text-body-sm text-on-surface-muted">
              No anonymous scan IP hashes recorded in this window.
            </p>
          ) : (
            <div className="divide-y divide-outline-subtle rounded-lg border border-outline-subtle">
              {(data?.topIpHashes ?? []).map((row) => (
                <div
                  key={row.ipHash}
                  className="flex items-center justify-between px-4 py-2.5 text-body-sm"
                >
                  <code
                    className="font-mono text-caption text-on-surface"
                    title={`${row.ipHash} (hashed, not a raw IP)`}
                  >
                    {row.ipHash.slice(0, 16)}…
                  </code>
                  <span className="font-mono font-semibold text-on-surface">
                    {row.scanCount} scans
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="space-y-3">
          <h2 className="text-h3 font-semibold text-on-surface">
            Most Scanned Public Domains
          </h2>
          {(data?.topDomains ?? []).length === 0 ? (
            <p className="text-body-sm text-on-surface-muted">
              No anonymous scans in this window.
            </p>
          ) : (
            <div className="divide-y divide-outline-subtle rounded-lg border border-outline-subtle">
              {(data?.topDomains ?? []).map((row) => (
                <div
                  key={row.domain}
                  className="flex items-center justify-between px-4 py-2.5 text-body-sm"
                >
                  <Link
                    href={`/admin/scans?search=${encodeURIComponent(row.domain)}`}
                    className="font-mono font-semibold text-primary hover:underline"
                  >
                    {row.domain}
                  </Link>
                  <span className="font-mono text-on-surface-muted">
                    {row.scanCount} scans
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
      )}

      {ready && (
      <Card className="space-y-3">
        <h2 className="text-h3 font-semibold text-on-surface">
          Recent Security &amp; Policy Events
        </h2>
        {(data?.recentSecurityEvents ?? []).length === 0 ? (
          <p className="text-body-sm text-on-surface-muted">
            No blocked disposable sign-ins, delivery failures, or token-reuse
            events in this window.
          </p>
        ) : (
          <div className="divide-y divide-outline-subtle rounded-lg border border-outline-subtle">
            {(data?.recentSecurityEvents ?? []).map((ev) => (
              <div
                key={ev.id}
                className="flex flex-col justify-between gap-2 px-4 py-3 text-caption sm:flex-row sm:items-center"
              >
                <div className="min-w-0">
                  <span className="font-mono font-semibold text-on-surface">
                    {ev.action}
                  </span>
                  {ev.actorIpHash && (
                    <span
                      className="ml-2 font-mono text-on-surface-muted"
                      title={`${ev.actorIpHash} (hashed, not a raw IP)`}
                    >
                      IP Hash: {ev.actorIpHash.slice(0, 12)}…
                    </span>
                  )}
                  {formatDetails(ev.details) && (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-on-surface-muted hover:text-on-surface">
                        Details
                      </summary>
                      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-surface-muted p-2 font-mono text-on-surface-subtle">
                        {formatDetails(ev.details)}
                      </pre>
                    </details>
                  )}
                </div>
                <span className="shrink-0 tabular-nums text-on-surface-muted">
                  {new Date(ev.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>
      )}
    </>
  );
}

export default function AdminAbusePage() {
  return (
    <AdminAbuseContent />
  );
}
