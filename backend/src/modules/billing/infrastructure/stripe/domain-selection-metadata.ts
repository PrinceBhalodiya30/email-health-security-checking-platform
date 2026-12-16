/**
 * Domains chosen for Protect before payment travel in the Stripe subscription metadata, so no
 * database change is needed and the choice survives a browser or device switch. Stripe allows 500
 * characters per metadata value, so ids are packed into numbered keys. This is a convenience hint
 * only: it never grants protection, and every id is re-validated against the workspace when read.
 */
const KEY_PREFIX = 'protectDomainIds_';
const IDS_PER_KEY = 13; // 13 UUIDs + separators = 480 chars, under the 500 limit
const MAX_KEYS = 2; // 26 ids, above the 25 domain cap

export function encodeDomainSelection(
  domainIds: readonly string[],
): Record<string, string> {
  const unique = [...new Set(domainIds)];
  const out: Record<string, string> = {};
  for (
    let i = 0;
    i < Math.min(MAX_KEYS, Math.ceil(unique.length / IDS_PER_KEY));
    i++
  ) {
    out[`${KEY_PREFIX}${i}`] = unique
      .slice(i * IDS_PER_KEY, (i + 1) * IDS_PER_KEY)
      .join(',');
  }
  return out;
}

export function decodeDomainSelection(
  metadata: Record<string, string> | null | undefined,
): string[] {
  if (!metadata) return [];
  const ids: string[] = [];
  for (let i = 0; i < MAX_KEYS; i++) {
    const raw = metadata[`${KEY_PREFIX}${i}`];
    if (raw) ids.push(...raw.split(',').filter(Boolean));
  }
  return [...new Set(ids)];
}
