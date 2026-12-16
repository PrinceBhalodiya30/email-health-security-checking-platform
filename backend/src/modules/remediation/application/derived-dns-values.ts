/**
 * DNS values that can be derived from scan evidence without guessing.
 *
 * Pure functions, no Nest/Prisma. Each returns null whenever the evidence is
 * not specific enough, so the Fix Wizard never publishes an invented value.
 */

/** CAA `issue` identifiers for Certificate Authorities we can recognise by name. */
const CA_IDENTIFIERS: ReadonlyArray<{ match: RegExp; identifier: string }> = [
  { match: /let'?s\s*encrypt|letsencrypt/i, identifier: 'letsencrypt.org' },
  { match: /digicert/i, identifier: 'digicert.com' },
  { match: /sectigo|comodo|zerossl/i, identifier: 'sectigo.com' },
  { match: /globalsign/i, identifier: 'globalsign.com' },
  { match: /google\s*trust/i, identifier: 'pki.goog' },
  { match: /amazon/i, identifier: 'amazon.com' },
  { match: /go\s*daddy/i, identifier: 'godaddy.com' },
];

/** CAA issuer identifier for the CA that issued the site's current certificate. */
export function caaIdentifierForIssuer(issuer: unknown): string | null {
  if (typeof issuer !== 'string' || !issuer.trim()) return null;
  return CA_IDENTIFIERS.find((ca) => ca.match.test(issuer))?.identifier ?? null;
}

export interface DerivedMxRecord {
  priority: number;
  value: string;
  provider: string;
}

/**
 * The MX record for a domain whose SPF shows exactly one hosted-mail provider
 * with a published, domain-derivable MX target. Returns null when none or
 * several are detected (the owner must pick), or for any other provider.
 */
export function mxRecordForSenders(
  domain: string,
  senders: readonly string[],
): DerivedMxRecord | null {
  const records: DerivedMxRecord[] = [];
  if (senders.includes('Google Workspace')) {
    records.push({
      priority: 1,
      value: 'smtp.google.com.',
      provider: 'Google Workspace',
    });
  }
  if (senders.includes('Microsoft 365')) {
    records.push({
      priority: 0,
      value: `${domain.replaceAll('.', '-')}.mail.protection.outlook.com.`,
      provider: 'Microsoft 365',
    });
  }
  return records.length === 1 ? records[0] : null;
}
