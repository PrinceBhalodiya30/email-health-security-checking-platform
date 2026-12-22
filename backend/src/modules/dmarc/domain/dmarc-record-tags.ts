/** Pure helpers for reading and rewriting a published DMARC TXT record. */

export function parseDmarcTags(record: string): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const part of record.split(';')) {
    const index = part.indexOf('=');
    if (index > 0) {
      tags[part.slice(0, index).trim().toLowerCase()] = part
        .slice(index + 1)
        .trim();
    }
  }
  return tags;
}

export function appendRuaToValidRecord(
  trimmed: string,
  targetRua: string,
): string {
  const parts = trimmed
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  let ruaUpdated = false;
  const rebuilt = parts.map((part) => {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) return part;
    if (part.slice(0, eqIdx).trim().toLowerCase() !== 'rua') return part;
    ruaUpdated = true;
    const existing = part
      .slice(eqIdx + 1)
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    const alreadyPresent = existing.some(
      (item) => item.toLowerCase() === targetRua.toLowerCase(),
    );
    if (!alreadyPresent) existing.push(targetRua);
    return `rua=${existing.join(',')}`;
  });
  if (!ruaUpdated) rebuilt.push(`rua=${targetRua}`);
  return rebuilt.join('; ');
}

/**
 * Loose structural check of an EXISTING published record (distinct from
 * validateDmarcRecordStrict, which validates a record we are about to offer).
 */
export function validateExistingDmarcRecord(record: string): {
  valid: boolean;
  warning: string | null;
} {
  const parts = record
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0 || !/^v\s*=\s*dmarc1$/i.test(parts[0])) {
    return {
      valid: false,
      warning:
        'Existing DMARC record is malformed (must start with v=DMARC1). Replaced with a clean record.',
    };
  }
  const seen = new Set<string>();
  let policy: string | null = null;
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) {
      return {
        valid: false,
        warning:
          'Existing DMARC record has invalid tag syntax. Replaced with a clean record.',
      };
    }
    const key = part.slice(0, eq).trim().toLowerCase();
    const val = part.slice(eq + 1).trim();
    if (seen.has(key)) {
      return {
        valid: false,
        warning: `Existing DMARC record has duplicate "${key}=" tag. Replaced with a clean record.`,
      };
    }
    seen.add(key);
    if (key === 'p') {
      policy = val.toLowerCase();
    }
  }
  if (!policy || !['none', 'quarantine', 'reject'].includes(policy)) {
    return {
      valid: false,
      warning:
        'Existing DMARC record is missing a valid policy (p=none|quarantine|reject). Replaced with a clean record.',
    };
  }
  return { valid: true, warning: null };
}

export function buildReplacementDmarcRecord(
  currentRecord: string | null,
  targetRua: string | null,
): { newRecord: string; malformedRecord: boolean; warning: string | null } {
  const fallbackRecord = targetRua
    ? `v=DMARC1; p=none; rua=${targetRua}`
    : 'v=DMARC1; p=none';

  if (!currentRecord) {
    return {
      newRecord: fallbackRecord,
      malformedRecord: false,
      warning: null,
    };
  }

  const trimmed = currentRecord.trim();
  const validation = validateExistingDmarcRecord(trimmed);
  if (!validation.valid) {
    return {
      newRecord: fallbackRecord,
      malformedRecord: true,
      warning: validation.warning,
    };
  }

  return {
    newRecord: targetRua ? appendRuaToValidRecord(trimmed, targetRua) : trimmed,
    malformedRecord: false,
    warning: null,
  };
}
