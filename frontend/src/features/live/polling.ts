/**
 * Shared live-update (polling) helpers. All intervals pause while the tab is
 * hidden because the queries also set `refetchIntervalInBackground: false`.
 */
export const ALERT_POLL_MS = 45_000;
export const LIST_POLL_MS = 60_000;
export const ACTIVE_SCAN_POLL_MS = 4_000;
export const VERIFICATION_POLL_MS = 5_000;

/** Query options shared by every live query (pause when hidden, refresh on focus). */
export const LIVE_QUERY_OPTIONS = {
  refetchIntervalInBackground: false,
  refetchOnWindowFocus: true,
} as const;

const ACTIVE_SCAN_STATUSES = new Set(['QUEUED', 'RUNNING']);

export function isScanActive(status: string | null | undefined): boolean {
  return ACTIVE_SCAN_STATUSES.has((status ?? '').toUpperCase());
}

/** Poll the scans list only while at least one row is still queued/running. */
export function scansListRefetchInterval(
  items: ReadonlyArray<{ status: string }> | undefined,
): number | false {
  return items?.some((item) => isScanActive(item.status))
    ? ACTIVE_SCAN_POLL_MS
    : false;
}

/** Poll domain verification until it is VERIFIED / EXPIRED / FAILED. */
export function verificationRefetchInterval(
  challengeIssued: boolean,
  status: string | null | undefined,
): number | false {
  if (!challengeIssued) return false;
  const s = (status ?? '').toUpperCase();
  if (s === 'VERIFIED' || s === 'EXPIRED' || s === 'FAILED') return false;
  return VERIFICATION_POLL_MS;
}

/** Badge text: caps at 99+, hidden when zero. */
export function formatBadgeCount(count: number | undefined | null): string | null {
  if (!count || count <= 0) return null;
  return count > 99 ? '99+' : String(count);
}

export function newAlertsMessage(delta: number): string {
  if (delta <= 0) return '';
  return delta === 1 ? '1 new alert' : `${delta} new alerts`;
}
