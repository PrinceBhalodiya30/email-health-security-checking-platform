export type FixTiming = 'NOW' | 'THIS_WEEK' | 'LATER';

export type FixStepLifecycleStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'USER_CONFIRMED'
  | 'VERIFIED_RESOLVED'
  | 'VERIFICATION_FAILED'
  | 'SKIPPED';

export type SupportedArtifactFormat = 'TXT' | 'CSV' | 'JSON';

export interface AuthenticatedTenantContext {
  userId: string;
}

export interface FixPlanStepDomain {
  stepOrder: number;
  checkType: string;
  findingId: string | null;
  title: string;
  location: string;
  timing: FixTiming;
  status: FixStepLifecycleStatus;
  prerequisites: string[];
  risk: string;
  expectedImpact: string;
  instructions: string[];
  verificationSteps: string[];
  recordText: string | null;
  recordType?: string | null;
  host?: string | null;
  currentValue?: string | null;
  recommendedValue?: string | null;
  ttl?: string | null;
  copyValue?: string | null;
  /** Provider-specific steps for adding this record (see dns-provider-guides). */
  providerInstructions?: string[];
  userConfirmedAt: Date | null;
  verifiedResolvedAt: Date | null;
  verificationScanId: string | null;
}

export interface FixPlanDomain {
  id: string;
  sourceScanId: string;
  domain: string;
  headline: string;
  steps: FixPlanStepDomain[];
  createdAt: Date;
  updatedAt: Date;
}

export class InvalidFixStepTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidFixStepTransitionError';
  }
}

export class UnsupportedArtifactFormatError extends Error {
  constructor(format: string) {
    super(
      `Artifact format "${format}" is not supported by the current generator`,
    );
    this.name = 'UnsupportedArtifactFormatError';
  }
}

export class TenantAccessDeniedError extends Error {
  constructor(message = 'Authenticated tenant access is required') {
    super(message);
    this.name = 'TenantAccessDeniedError';
  }
}

const ALLOWED_STEP_TRANSITIONS: Record<
  FixStepLifecycleStatus,
  ReadonlySet<FixStepLifecycleStatus>
> = {
  PENDING: new Set(['IN_PROGRESS', 'USER_CONFIRMED', 'SKIPPED']),
  IN_PROGRESS: new Set(['USER_CONFIRMED', 'SKIPPED', 'PENDING']),
  USER_CONFIRMED: new Set(['VERIFIED_RESOLVED', 'VERIFICATION_FAILED']),
  VERIFICATION_FAILED: new Set(['IN_PROGRESS', 'USER_CONFIRMED', 'SKIPPED']),
  VERIFIED_RESOLVED: new Set([]),
  SKIPPED: new Set(['PENDING', 'IN_PROGRESS']),
};

/**
 * Enforces Fix Wizard step lifecycle rules:
 * - User confirmation ("USER_CONFIRMED") is strictly separate from technical verification.
 * - "VERIFIED_RESOLVED" is only allowed after a real verification scan confirms the issue is fixed.
 */
export function assertValidFixStepTransition(
  current: FixStepLifecycleStatus,
  next: FixStepLifecycleStatus,
  options: { verificationScanConfirmed?: boolean } = {},
): void {
  if (current === next) {
    return;
  }

  const allowed = ALLOWED_STEP_TRANSITIONS[current];
  if (!allowed?.has(next)) {
    throw new InvalidFixStepTransitionError(
      `Invalid fix step transition from ${current} to ${next}`,
    );
  }

  if (next === 'VERIFIED_RESOLVED' && !options.verificationScanConfirmed) {
    throw new InvalidFixStepTransitionError(
      'A fix step can only transition to VERIFIED_RESOLVED after a real verification scan confirms the finding is resolved',
    );
  }
}
