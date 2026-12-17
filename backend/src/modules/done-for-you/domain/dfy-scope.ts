/**
 * Done for You service scope and DNS-change authorisation (pure, no framework).
 *
 * The £149 package covers a bounded number of sending platforms. More platforms are quoted
 * separately by the team, so the cap is enforced when the order is created, not by staff memory.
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
  authorisation: {
    acceptedAt: string;
    version: string;
    userId: string;
    ip: string | null;
  };
}

export class DfyScopeError extends Error {}

/** Validates the chosen platforms and returns the record to store. Throws DfyScopeError. */
export function buildScopeRecord(input: {
  platforms: readonly string[];
  authorisationAccepted: boolean;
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
  return {
    platforms: unique as DfyPlatform[],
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
