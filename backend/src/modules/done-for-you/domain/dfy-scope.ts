/**
 * Done for You service scope and DNS-change authorisation (pure, no framework).
 *
 * The £149 package covers a bounded number of sending platforms. More platforms are quoted
 * separately by the team (manual fixed quote, see docs/DFY_PLATFORM_SCOPE_AND_PRICING.md), so the cap
 * is enforced when the order is created, not by staff memory. There is intentionally no per-platform price.
 * The scope and the customer's authorisation are stored in `orders.metadata.scope`; no schema
 * change is needed.
 */
export const DFY_MAX_PLATFORMS = 2;

/** Bump when the authorisation wording shown to the customer changes. */
export const DFY_AUTHORISATION_VERSION = '2026-12-v1';

export const DFY_PLATFORMS = [
  'SHOPIFY',
  'KLAVIYO',
  'MAILCHIMP',
  'GOOGLE_WORKSPACE',
  'MICROSOFT_365',
  'SENDGRID',
  'BREVO',
  'POSTMARK',
  'AMAZON_SES',
  'MAILGUN',
  'HUBSPOT',
  'ZENDESK',
  'OTHER',
] as const;

export type DfyPlatform = (typeof DFY_PLATFORMS)[number];

export interface DfyScopeRecord {
  platforms: DfyPlatform[];
  /** The one unlisted platform named by the customer when OTHER is chosen. */
  otherPlatformName?: string;
  authorisation: {
    acceptedAt: string;
    version: string;
    userId: string;
    ip: string | null;
  };
}

export const MAX_OTHER_NAME = 60;
/** Separators that suggest more than one platform in a single name. */
const OTHER_MULTI = /[,;&/+|]|\b(and|or)\b/i;

export class DfyScopeError extends Error {}

/** Validates the chosen platforms and returns the record to store. Throws DfyScopeError. */
export function buildScopeRecord(input: {
  platforms: readonly string[];
  authorisationAccepted: boolean;
  otherPlatformName?: string | null;
  userId: string;
  ip: string | null;
  now: Date;
}): DfyScopeRecord {
  if (!input.authorisationAccepted) {
    throw new DfyScopeError(
      'You must authorise DNS changes for this domain before ordering.',
    );
  }
  const unique = [...new Set(input.platforms)];
  if (unique.length === 0) {
    throw new DfyScopeError('Choose at least one sending platform.');
  }
  const known = new Set<string>(DFY_PLATFORMS);
  if (unique.some((p) => !known.has(p))) {
    throw new DfyScopeError('Unknown sending platform.');
  }
  if (unique.length > DFY_MAX_PLATFORMS) {
    throw new DfyScopeError(
      `Done for You covers up to ${DFY_MAX_PLATFORMS} sending platforms. Contact us for a fixed quote for more.`,
    );
  }
  // "Other" stands for exactly one unlisted platform, which must be named, so it cannot be used
  // to cover several platforms under one label.
  let otherPlatformName: string | undefined;
  if (unique.includes('OTHER')) {
    const name = (input.otherPlatformName ?? '').replace(/\s+/g, ' ').trim();
    if (!name) {
      throw new DfyScopeError('Name the other sending platform.');
    }
    if (name.length > MAX_OTHER_NAME || OTHER_MULTI.test(name)) {
      throw new DfyScopeError(
        'Name one other sending platform only. Contact us for a fixed quote for more.',
      );
    }
    otherPlatformName = name;
  }
  return {
    platforms: unique as DfyPlatform[],
    ...(otherPlatformName ? { otherPlatformName } : {}),
    authorisation: {
      acceptedAt: input.now.toISOString(),
      version: DFY_AUTHORISATION_VERSION,
      userId: input.userId,
      ip: input.ip,
    },
  };
}

/** Reads a stored scope record back from order metadata; tolerates orders created before it existed. */
export function scopeFromMetadata(
  meta: Record<string, unknown>,
): DfyScopeRecord | null {
  const s = meta.scope;
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  const rec = s as Partial<DfyScopeRecord>;
  if (!Array.isArray(rec.platforms) || !rec.authorisation) return null;
  return rec as DfyScopeRecord;
}

export interface DfyFixesApprovalRecord {
  approvedAt: string;
  approvedByUserId: string;
  fixesSnapshot: string[];
}

export interface DfyFixesApprovalView {
  approvedAt: string;
  approvedByUserId: string;
}

/**
 * Reads the customer's approval of `agreedFixes` from order metadata. Returns null if not yet
 * approved or if staff changed `agreedFixes` after the customer approved a different list.
 */
export function fixesApprovalFromMetadata(
  meta: Record<string, unknown>,
  currentAgreedFixes: readonly string[],
): DfyFixesApprovalView | null {
  if (currentAgreedFixes.length === 0) return null;
  const raw = meta.fixesApproval;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Partial<DfyFixesApprovalRecord>;
  if (
    typeof rec.approvedAt !== 'string' ||
    typeof rec.approvedByUserId !== 'string' ||
    !Array.isArray(rec.fixesSnapshot)
  ) {
    return null;
  }
  if (
    rec.fixesSnapshot.length !== currentAgreedFixes.length ||
    rec.fixesSnapshot.some((f, i) => f !== currentAgreedFixes[i])
  ) {
    return null;
  }
  return {
    approvedAt: rec.approvedAt,
    approvedByUserId: rec.approvedByUserId,
  };
}
