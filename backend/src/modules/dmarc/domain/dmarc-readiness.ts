import { DMARC_READINESS_MIN_COVERAGE_DAYS } from './dmarc.constants';

export type DmarcReadinessStatus =
  | 'INSUFFICIENT_DATA'
  | 'ACTION_REQUIRED'
  | 'READY_FOR_QUARANTINE'
  | 'READY_FOR_REJECT';

export function computeCoverageWindow(
  reports: Array<{ begin_date: Date; end_date: Date }>,
): {
  coverageStart: Date | null;
  coverageEnd: Date | null;
  coverageDays: number;
} {
  const coverageStart = reports[0]?.begin_date ?? null;
  const coverageEnd = reports.at(-1)?.end_date ?? null;
  const distinctUtcDays = new Set<string>();
  for (const report of reports) {
    const startDay = Date.UTC(
      report.begin_date.getUTCFullYear(),
      report.begin_date.getUTCMonth(),
      report.begin_date.getUTCDate(),
    );
    const endDate = new Date(Math.max(startDay, report.end_date.getTime() - 1));
    const endDay = Date.UTC(
      endDate.getUTCFullYear(),
      endDate.getUTCMonth(),
      endDate.getUTCDate(),
    );
    for (let day = startDay; day <= endDay; day += 86_400_000) {
      distinctUtcDays.add(new Date(day).toISOString().slice(0, 10));
    }
  }
  return { coverageStart, coverageEnd, coverageDays: distinctUtcDays.size };
}

export function buildActionableSenders(
  failingNonBlocked: Array<{
    id: string;
    provider_name: string;
    failing_messages: number;
    recommendation?: string;
    dmarc_sender_decisions: { status: string } | null;
  }>,
  ignoredUnauthenticated: Array<{
    id: string;
    provider_name: string;
    failing_messages: number;
    recommendation?: string;
  }>,
) {
  const actionableMap = new Map<
    string,
    {
      id: string;
      providerName: string;
      status: string;
      failingMessages: number;
      reason: string;
      recommendation: string | null;
    }
  >();
  for (const s of failingNonBlocked) {
    actionableMap.set(s.id, {
      id: s.id,
      providerName: s.provider_name,
      status: s.dmarc_sender_decisions?.status ?? 'UNREVIEWED',
      failingMessages: s.failing_messages,
      reason:
        s.failing_messages > 0
          ? `${s.failing_messages} failing message(s) — fix SPF/DKIM alignment or mark as spoofing (BLOCKED).`
          : 'No DMARC-passing messages observed yet.',
      recommendation: s.recommendation ?? null,
    });
  }
  for (const s of ignoredUnauthenticated) {
    actionableMap.set(s.id, {
      id: s.id,
      providerName: s.provider_name,
      status: 'IGNORED',
      failingMessages: s.failing_messages,
      reason:
        'Ignored sender is not passing DMARC authentication; resolve or block before enforcing.',
      recommendation: s.recommendation ?? null,
    });
  }
  return [...actionableMap.values()];
}

export function resolveReadinessStatus(input: {
  coverageDays: number;
  meaningfulMessageCount: number;
  /** Minimum recent messages (DMARC_READINESS_MIN_MESSAGES) before enforcement can be advised. */
  minMessages: number;
  nonBlockedCount: number;
  hasBlockers: boolean;
  currentPolicy: string;
}): DmarcReadinessStatus {
  if (input.currentPolicy === 'unknown') {
    return 'INSUFFICIENT_DATA';
  }
  if (
    input.coverageDays < DMARC_READINESS_MIN_COVERAGE_DAYS ||
    input.meaningfulMessageCount < input.minMessages ||
    input.nonBlockedCount === 0
  ) {
    return 'INSUFFICIENT_DATA';
  }
  if (input.hasBlockers) {
    return 'ACTION_REQUIRED';
  }
  if (
    input.currentPolicy === 'reject' ||
    input.currentPolicy === 'quarantine'
  ) {
    return 'READY_FOR_REJECT';
  }
  return 'READY_FOR_QUARANTINE';
}

export function resolveRecommendedNextPolicy(
  status: DmarcReadinessStatus,
  currentPolicy: string,
): 'quarantine' | 'reject' | null {
  if (currentPolicy === 'unknown') return null;
  if (status === 'READY_FOR_REJECT') return 'reject';
  if (status === 'READY_FOR_QUARANTINE') return 'quarantine';
  return currentPolicy === 'none' ? 'quarantine' : 'reject';
}

export function buildNextSteps(
  status: string,
  currentPolicy: string,
  next: 'quarantine' | 'reject' | null,
  blockerCount: number,
): string[] {
  switch (status) {
    case 'INSUFFICIENT_DATA':
      return currentPolicy === 'unknown'
        ? ['We could not read your DMARC record. Retry once DNS is reachable.']
        : [
            `Keep p=${currentPolicy} and keep collecting reports; at least ${DMARC_READINESS_MIN_COVERAGE_DAYS} days of data are needed before moving to enforcement.`,
          ];
    case 'ACTION_REQUIRED':
      return [
        `Fix ${blockerCount} failing sender(s) (or mark real spoofing as "Not mine") before moving from p=${currentPolicy} to p=${next ?? 'quarantine'}.`,
        'Re-check after the next day of reports arrives.',
      ];
    case 'READY_FOR_QUARANTINE':
      return [
        'All legitimate senders pass. Move to p=quarantine (consider pct=25 first, then raise to 100).',
        'Watch reports for a week before moving to p=reject.',
      ];
    default:
      return [
        'All legitimate senders pass. You can move to p=reject once quarantine has run cleanly.',
      ];
  }
}
