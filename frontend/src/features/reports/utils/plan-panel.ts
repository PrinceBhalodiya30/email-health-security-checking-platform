import type { PublicScanCheck, PublicScanRecommendation } from '@/types/public-scan';
import { DONE_FOR_YOU_SCOPE_NOTES } from './plan-copy';

const ATTENTION = new Set(['FAIL', 'WARN', 'WARNING', 'ERROR']);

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

const WARNING_STATUSES = new Set(['WARN', 'WARNING']);
const FAILED_STATUSES = new Set(['FAIL', 'ERROR']);
const UNASSESSED_STATUSES = new Set(['NOT_ASSESSED', 'SKIPPED']);

export interface CheckSummary {
  failed: number;
  warnings: number;
  passed: number;
  /** NOT_ASSESSED or SKIPPED: the check was not performed, so it is neither passed nor failed. */
  unassessed: number;
}

/** Counts each status family separately. BIMI is informational and never counted. */
export function summariseChecks(checks: readonly PublicScanCheck[]): CheckSummary {
  const summary: CheckSummary = { failed: 0, warnings: 0, passed: 0, unassessed: 0 };
  for (const c of checks) {
    if (c.checkType === 'BIMI') continue;
    if (FAILED_STATUSES.has(c.status)) summary.failed += 1;
    else if (WARNING_STATUSES.has(c.status)) summary.warnings += 1;
    else if (c.status === 'PASS') summary.passed += 1;
    else if (UNASSESSED_STATUSES.has(c.status)) summary.unassessed += 1;
  }
  return summary;
}

/**
 * What the report can honestly say about the domain:
 * - issues: something failed or warns.
 * - unassessed: nothing failed, but nothing was confirmed healthy either (checks did not run).
 * - clean: at least one check passed and nothing needs attention. Some checks may still be unassessed.
 */
export type ReportCondition = 'issues' | 'unassessed' | 'clean';

export function reportCondition(summary: CheckSummary): ReportCondition {
  if (summary.failed + summary.warnings > 0) return 'issues';
  if (summary.passed === 0) return 'unassessed';
  return 'clean';
}

/**
 * How strongly to suggest hands-on help. Driven by real findings, never by warnings alone.
 * - none: nothing to fix.
 * - minor: warnings only, or no failed check.
 * - standard: at least one failed check, none rated critical/high.
 * - serious: one critical/high recommendation.
 * - multiple: two or more critical/high recommendations.
 */
export type FindingSeverity = 'none' | 'minor' | 'standard' | 'serious' | 'multiple';

export function findingSeverity(
  summary: CheckSummary,
  recommendations: readonly PublicScanRecommendation[],
): FindingSeverity {
  if (summary.failed + summary.warnings === 0) return 'none';
  if (summary.failed === 0) return 'minor';
  const serious = recommendations.filter((r) => r.severity === 'CRITICAL' || r.severity === 'HIGH').length;
  if (serious >= 2) return 'multiple';
  if (serious === 1) return 'serious';
  return 'standard';
}

/** Check types the Fix Wizard generates steps for (backend remediation/fix-wizard-generator). */
const WIZARD_CHECKS = new Set(['SPF', 'DKIM', 'DMARC', 'MX', 'MTA_STS', 'TLS_RPT', 'CAA', 'DNSSEC']);

export interface FindingAction {
  checkType: string;
  status: 'FAIL' | 'WARNING';
  wizardSupported: boolean;
  /**
   * Done for You is suggested for this finding only when the check failed (not just warned), the
   * wizard supports it, and its own recommendation is CRITICAL or HIGH.
   */
  offerDoneForYou: boolean;
  /** Qualification shown next to a Done for You suggestion. */
  scopeNote: string | null;
}

export function findingActions(
  checks: readonly PublicScanCheck[],
  recommendations: readonly PublicScanRecommendation[] = [],
): FindingAction[] {
  const serious = new Set(
    recommendations.filter((r) => r.severity === 'CRITICAL' || r.severity === 'HIGH').map((r) => r.affectedCheck),
  );
  return checks
    .filter((c) => c.checkType !== 'BIMI' && (FAILED_STATUSES.has(c.status) || WARNING_STATUSES.has(c.status)))
    .map((c) => {
      const failed = FAILED_STATUSES.has(c.status);
      const wizardSupported = WIZARD_CHECKS.has(c.checkType);
      return {
        checkType: c.checkType,
        status: failed ? ('FAIL' as const) : ('WARNING' as const),
        wizardSupported,
        offerDoneForYou: failed && wizardSupported && serious.has(c.checkType),
        scopeNote: DONE_FOR_YOU_SCOPE_NOTES[c.checkType] ?? null,
      };
    });
}

export interface OrderLike {
  id: string;
  status: string;
  domainId: string | null;
  domainName: string | null;
}

/** Orders for this domain that still matter to the customer (not cancelled, refunded or finished). */
const OPEN_ORDER = new Set(['PENDING_PAYMENT', 'PAID', 'IN_PROGRESS']);

export function openOrderForDomain(
  orders: readonly OrderLike[],
  domainName: string,
  domainId: string | null,
): OrderLike | null {
  const name = domainName.toLowerCase();
  return (
    orders.find(
      (o) =>
        OPEN_ORDER.has(o.status) &&
        ((domainId !== null && o.domainId === domainId) || o.domainName?.toLowerCase() === name),
    ) ?? null
  );
}
