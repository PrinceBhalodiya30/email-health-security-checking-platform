import type {
  AppliedDnsChange,
  DnsEvidence,
  OutstandingItem,
  PlatformEvidence,
} from './completion-evidence';

/** Snapshot of the work, frozen when the job is marked done so later scans cannot change it. */
export interface ReportScan {
  scanId: string;
  score: number | null;
  grade: string | null;
  completedAt: string | null;
}

export interface CompletionReport {
  generatedAt: string;
  domain: string;
  before: ReportScan | null;
  after: ReportScan | null;
  /** after - before; null when either score is unavailable. */
  scoreChange: number | null;
  agreedFixes: string[];
  fixPlanSteps: string[];
  teamNotes: string | null;
  summary: string;
  /** Evidence below is absent on reports frozen before it existed. */
  dnsEvidence?: DnsEvidence;
  outstanding?: { items: OutstandingItem[]; truncated: boolean };
  platformEvidence?: PlatformEvidence[];
  /** DNS edits we made and verified (exact before/after), not just what the scans observed. */
  appliedChanges?: AppliedDnsChange[];
}

export function buildCompletionReport(input: {
  domain: string;
  before: ReportScan | null;
  after: ReportScan | null;
  agreedFixes: string[];
  fixPlanSteps: string[];
  teamNotes: string | null;
  now: Date;
  dnsEvidence?: DnsEvidence;
  outstanding?: { items: OutstandingItem[]; truncated: boolean };
  platformEvidence?: PlatformEvidence[];
  appliedChanges?: AppliedDnsChange[];
}): CompletionReport {
  const b = input.before?.score ?? null;
  const a = input.after?.score ?? null;
  const scoreChange = a !== null && b !== null ? a - b : null;
  const summary =
    scoreChange === null
      ? `Done for You work on ${input.domain} is complete.`
      : scoreChange > 0
        ? `Done for You work on ${input.domain} is complete. The email health score moved from ${b} to ${a} (+${scoreChange}).`
        : scoreChange === 0
          ? `Done for You work on ${input.domain} is complete. The score stayed at ${a}.`
          : `Done for You work on ${input.domain} is complete. The score changed from ${b} to ${a} (${scoreChange}); see the notes from our team.`;
  return {
    generatedAt: input.now.toISOString(),
    domain: input.domain,
    before: input.before,
    after: input.after,
    scoreChange,
    agreedFixes: input.agreedFixes,
    fixPlanSteps: input.fixPlanSteps,
    teamNotes: input.teamNotes,
    summary,
    ...(input.dnsEvidence ? { dnsEvidence: input.dnsEvidence } : {}),
    ...(input.outstanding ? { outstanding: input.outstanding } : {}),
    ...(input.platformEvidence
      ? { platformEvidence: input.platformEvidence }
      : {}),
    ...(input.appliedChanges?.length
      ? { appliedChanges: input.appliedChanges }
      : {}),
  };
}
