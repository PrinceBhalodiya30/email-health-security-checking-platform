/**
 * Strict validation of a DMARC TXT record (feature 3.7). The setup helper runs
 * this on the record it GENERATES, and the UI only allows copying when it is
 * valid, so a customer can never be handed a record that breaks their policy.
 */
export interface DmarcRecordValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

const POLICIES = new Set(['none', 'quarantine', 'reject']);
const MAILTO =
  /^mailto:[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(![0-9]+[kKmMgGtT]?)?$/i;
/** A single DNS TXT string holds at most 255 bytes; longer values must be split. */
const TXT_STRING_LIMIT = 255;
const MAX_RECORD_LENGTH = 1000;

export function validateDmarcRecordStrict(
  record: string,
  expectedRua?: string | null,
): DmarcRecordValidation {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (/["\r\n\t]/.test(record)) {
    errors.push('The record must be a single line without quotes.');
  }
  if (record.length > MAX_RECORD_LENGTH) {
    errors.push(`The record is too long (${record.length} characters).`);
  } else if (record.length > TXT_STRING_LIMIT) {
    warnings.push(
      'The record is longer than 255 characters; your DNS provider must store it as multiple quoted strings (most do this automatically).',
    );
  }

  const parts = record
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0 || !/^v\s*=\s*DMARC1$/i.test(parts[0])) {
    errors.push('The record must start with v=DMARC1.');
    return { valid: false, errors, warnings };
  }

  const tags = new Map<string, string>();
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) {
      errors.push(`Invalid tag "${part.slice(0, 40)}": expected name=value.`);
      continue;
    }
    const key = part.slice(0, eq).trim().toLowerCase();
    const value = part.slice(eq + 1).trim();
    if (tags.has(key)) {
      errors.push(`Duplicate "${key}=" tag.`);
      continue;
    }
    tags.set(key, value);
  }

  const policy = tags.get('p')?.toLowerCase();
  if (!policy) {
    errors.push('Missing required p= policy (none, quarantine or reject).');
  } else if (!POLICIES.has(policy)) {
    errors.push(`Invalid p= policy "${policy}".`);
  } else if (parts[1] && !/^p\s*=/i.test(parts[1])) {
    warnings.push('p= should be the second tag, directly after v=DMARC1.');
  }
  const sp = tags.get('sp')?.toLowerCase();
  if (sp !== undefined && !POLICIES.has(sp)) {
    errors.push(`Invalid sp= policy "${sp}".`);
  }
  for (const key of ['adkim', 'aspf']) {
    const value = tags.get(key)?.toLowerCase();
    if (value !== undefined && value !== 'r' && value !== 's') {
      errors.push(`${key}= must be "r" or "s".`);
    }
  }
  const pct = tags.get('pct');
  if (pct !== undefined) {
    const n = Number(pct);
    if (!/^\d{1,3}$/.test(pct) || n < 0 || n > 100) {
      errors.push('pct= must be a whole number from 0 to 100.');
    }
  }
  const ri = tags.get('ri');
  if (ri !== undefined && !/^[1-9]\d{0,9}$/.test(ri)) {
    errors.push('ri= must be a positive whole number of seconds.');
  }

  const ruaEntries: string[] = [];
  for (const key of ['rua', 'ruf']) {
    const value = tags.get(key);
    if (value === undefined) continue;
    const entries = value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    if (entries.length === 0) errors.push(`${key}= has no destination.`);
    for (const entry of entries) {
      if (!MAILTO.test(entry)) {
        errors.push(
          `${key}= destination "${entry.slice(0, 60)}" is not a valid mailto: address.`,
        );
      }
    }
    if (key === 'rua') ruaEntries.push(...entries);
  }
  if (expectedRua) {
    const present = ruaEntries.some(
      (entry) => entry.toLowerCase() === expectedRua.toLowerCase(),
    );
    if (!present) {
      errors.push('The DomainPulse reporting address is missing from rua=.');
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}
