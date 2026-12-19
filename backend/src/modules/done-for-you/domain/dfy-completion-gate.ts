/**
 * Completion gate for Done for You jobs (pure). A job may only be marked DONE when the customer
 * approved the agreed fixes, no DNS change is unresolved, the after-scan is newer than the last
 * verified DNS change, and each in-scope platform has an evidence note (or an audited waiver).
 * Returns the reasons that block completion; an empty list means the job may complete.
 */
export interface GateDnsChange {
  status: 'PENDING' | 'VERIFIED' | 'VERIFICATION_PENDING' | 'FAILED';
  verifiedAt: Date | null;
  completedAt: Date | null;
}

export interface CompletionGateInput {
  approvalPresent: boolean;
  dnsChanges: readonly GateDnsChange[];
  afterScanCompletedAt: Date | null;
  scopePlatforms: readonly string[];
  evidencePlatforms: readonly string[];
  platformWaiver: string | null;
}

export function completionBlockers(input: CompletionGateInput): string[] {
  const out: string[] = [];
  if (!input.approvalPresent) {
    out.push('The customer has not approved the current list of agreed fixes.');
  }
  const unresolved = input.dnsChanges.filter((c) => c.status !== 'VERIFIED');
  if (unresolved.length > 0) {
    out.push(
      `${unresolved.length} DNS change(s) are still pending, awaiting verification or failed.`,
    );
  }
  const lastVerified = input.dnsChanges
    .map((c) => c.verifiedAt ?? c.completedAt)
    .filter((d): d is Date => d instanceof Date)
    .reduce<number>((m, d) => Math.max(m, d.getTime()), 0);
  if (
    lastVerified > 0 &&
    (!input.afterScanCompletedAt ||
      input.afterScanCompletedAt.getTime() < lastVerified)
  ) {
    out.push('The after-scan must be run after the last verified DNS change.');
  }
  const have = new Set(input.evidencePlatforms);
  const missing = input.scopePlatforms.filter((p) => !have.has(p));
  if (missing.length > 0 && !input.platformWaiver) {
    out.push(
      `Record a platform evidence note for: ${missing.join(', ')} (or give a waiver reason).`,
    );
  }
  return out;
}
