/**
 * When to tell the customer a domain has become ready for a stricter DMARC policy (pure).
 * Alerts fire on a transition upward only, never on every recalculation, and never when the
 * domain is already at `p=reject` (nothing left to enforce).
 */
export type ReadinessStatus =
  | 'INSUFFICIENT_DATA'
  | 'ACTION_REQUIRED'
  | 'READY_FOR_QUARANTINE'
  | 'READY_FOR_REJECT';

const RANK: Record<ReadinessStatus, number> = {
  INSUFFICIENT_DATA: 0,
  ACTION_REQUIRED: 1,
  READY_FOR_QUARANTINE: 2,
  READY_FOR_REJECT: 3,
};

export function shouldAlertReadiness(
  previous: ReadinessStatus | null,
  current: ReadinessStatus,
  currentPolicy: string,
): boolean {
  if (current !== 'READY_FOR_QUARANTINE' && current !== 'READY_FOR_REJECT') {
    return false;
  }
  if (currentPolicy === 'reject') return false;
  return RANK[current] > RANK[previous ?? 'INSUFFICIENT_DATA'];
}

export function readinessAlertCopy(
  domain: string,
  status: 'READY_FOR_QUARANTINE' | 'READY_FOR_REJECT',
  counts: { passing: number; failing: number; unknown: number },
) {
  const next = status === 'READY_FOR_REJECT' ? 'reject' : 'quarantine';
  return {
    title: `${domain} may be ready to move DMARC to ${next}`,
    body:
      `Recent DMARC reports for ${domain} suggest it may be ready for a stricter policy (p=${next}). ` +
      `This is based on report data only: ${counts.passing} sender(s) passing, ${counts.failing} failing, ${counts.unknown} unknown. ` +
      'It does not guarantee that every legitimate sender is covered. Review your senders before you change the policy.',
    recommendedAction: `Review your senders on the DMARC page, then consider moving the policy to p=${next}.`,
  };
}
