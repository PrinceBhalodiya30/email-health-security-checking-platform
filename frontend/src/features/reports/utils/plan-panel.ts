import type { PublicScanCheck, PublicScanRecommendation } from '@/types/public-scan';

const ATTENTION = new Set(['FAIL', 'WARNING', 'ERROR']);

/** Checks that need the customer to act. BIMI is informational and never counted. */
export function checksNeedingAttention(checks: readonly PublicScanCheck[]): PublicScanCheck[] {
  return checks.filter((c) => c.checkType !== 'BIMI' && ATTENTION.has(c.status));
}

const SEVERITY_ORDER: Record<PublicScanRecommendation['severity'], number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
};

/** Titles of the most serious recommendations, for a short "what to fix first" list. */
export function topRecommendationTitles(
  recommendations: readonly PublicScanRecommendation[],
  limit = 3,
): string[] {
  return [...recommendations]
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
    .slice(0, limit)
    .map((r) => r.title);
}

export type DomainOrderReadiness =
  | { kind: 'ready'; domainId: string }
  | { kind: 'not-saved' }
  | { kind: 'unverified'; domainId: string };

/** Whether Done for You can be ordered for the scanned domain (it must be saved and verified). */
export function domainOrderReadiness(
  domainName: string,
  saved: ReadonlyArray<{ id: string; name: string; isVerified: boolean }>,
): DomainOrderReadiness {
  const match = saved.find((d) => d.name.toLowerCase() === domainName.toLowerCase());
  if (!match) return { kind: 'not-saved' };
  return match.isVerified
    ? { kind: 'ready', domainId: match.id }
    : { kind: 'unverified', domainId: match.id };
}
