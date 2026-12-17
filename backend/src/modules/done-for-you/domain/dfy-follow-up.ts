/** Follow-up verification scan state, stored in `orders.metadata.followUp`. */
export interface FollowUpState {
  status: 'SCHEDULED' | 'RUNNING' | 'COMPLETE' | 'FAILED' | 'SKIPPED';
  dueAt: string;
  scanId: string | null;
  completedAt: string | null;
  afterScore: number | null;
  followUpScore: number | null;
  regressed: boolean;
  reason: string | null;
}

export interface FollowUpEvaluation {
  regressed: boolean;
  delta: number | null;
}

/** A drop of at least this many points counts as a regression worth telling the customer about. */
export const FOLLOW_UP_REGRESSION_POINTS = 5;

export function evaluateFollowUp(
  afterScore: number | null,
  followUpScore: number | null,
): FollowUpEvaluation {
  if (afterScore === null || followUpScore === null) {
    return { regressed: false, delta: null };
  }
  const delta = followUpScore - afterScore;
  return { regressed: delta <= -FOLLOW_UP_REGRESSION_POINTS, delta };
}

export function followUpFromMetadata(
  meta: Record<string, unknown>,
): FollowUpState | null {
  const f = meta.followUp;
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
  return f as FollowUpState;
}
