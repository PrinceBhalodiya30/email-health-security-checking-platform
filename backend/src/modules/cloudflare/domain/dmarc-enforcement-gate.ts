/**
 * DMARC enforcement gate (pure). `p=none` is always allowed. `p=quarantine` and `p=reject` can drop
 * legitimate mail, so they are only allowed when a recent readiness snapshot supports that policy.
 * "No snapshot" is never treated as ready.
 */
export type DmarcReadinessStatus =
  | 'INSUFFICIENT_DATA'
  | 'ACTION_REQUIRED'
  | 'READY_FOR_QUARANTINE'
  | 'READY_FOR_REJECT';

/** A readiness snapshot older than this no longer supports enforcement. */
export const DMARC_READINESS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface DmarcReadinessEvidence {
  status: DmarcReadinessStatus;
  computedAt: Date;
}

/** Returns null when the policy may be applied, otherwise a customer-safe reason. */
export function dmarcEnforcementBlock(
  policy: string,
  readiness: DmarcReadinessEvidence | null,
  now: Date = new Date(),
): string | null {
  if (policy === 'none') return null;
  if (policy !== 'quarantine' && policy !== 'reject') return null;
  if (!readiness) {
    return `DMARC p=${policy} needs DMARC report evidence first. No readiness assessment exists for this domain yet, so start with p=none and collect reports.`;
  }
  if (
    now.getTime() - readiness.computedAt.getTime() >
    DMARC_READINESS_MAX_AGE_MS
  ) {
    return `The DMARC readiness assessment is more than 7 days old. Refresh it before enforcing p=${policy}.`;
  }
  const ok =
    policy === 'quarantine'
      ? readiness.status === 'READY_FOR_QUARANTINE' ||
        readiness.status === 'READY_FOR_REJECT'
      : readiness.status === 'READY_FOR_REJECT';
  if (ok) return null;
  return `DMARC p=${policy} is not supported by the current evidence (${readiness.status}). Keep p=none until the readiness check allows it.`;
}
