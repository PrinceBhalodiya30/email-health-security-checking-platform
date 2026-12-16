export interface ScanListItem {
  scanId: string;
  domain: string;
  domainId: string | null;
  status: string;
  scoreTotal: number | null;
  grade: string | null;
  createdAt: string;
  completedAt: string | null;
}

/**
 * The newest scan that has a result, one per domain. A scan without a score (queued, running or
 * failed) is never offered to the Fix Wizard, because it has nothing to fix yet.
 */
export function latestScanPerDomain(items: readonly ScanListItem[]): ScanListItem[] {
  const latest = new Map<string, ScanListItem>();
  for (const scan of items) {
    if (scan.scoreTotal === null) continue;
    const key = scan.domainId ?? scan.domain.toLowerCase();
    const current = latest.get(key);
    if (!current || Date.parse(scan.createdAt) > Date.parse(current.createdAt)) {
      latest.set(key, scan);
    }
  }
  return [...latest.values()].sort((a, b) => a.domain.localeCompare(b.domain));
}
