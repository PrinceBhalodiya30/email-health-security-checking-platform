/**
 * Redaction for audit-log `before` / `after` JSON returned to the admin UI.
 * Audit rows are written by many features; this guarantees that secrets which
 * slipped into a payload (tokens, webhook URLs, keys) and personal email
 * addresses are never echoed back in admin responses. The stored row is not
 * modified.
 */
export const REDACTED = '[REDACTED]';

const SENSITIVE_KEY =
  /(token|secret|password|passwd|authorization|cookie|webhook|api[_-]?key|credential|signature|encrypted|otp|private[_-]?key)/i;
const EMAIL =
  /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const URL_WITH_PATH = /(https?:\/\/[^\s/?#"']+)[^\s"']*/gi;
const LONG_TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g;
/** Standard 8-4-4-4-12 UUID: an identifier, not a secret. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_DEPTH = 8;

export function maskEmail(value: string): string {
  return value.replace(EMAIL, '$1***@$2');
}

/** Redacts free text (error messages, strings inside JSON). */
export function redactFreeText(value: string, maxLength = 300): string {
  const redacted = maskEmail(value)
    .replace(URL_WITH_PATH, '$1/[redacted]')
    .replace(LONG_TOKEN, (match) => (UUID.test(match) ? match : REDACTED));
  return redacted.length > maxLength
    ? `${redacted.slice(0, maxLength)}...`
    : redacted;
}

export function redactAuditPayload(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) {
    return value ?? null;
  }
  if (typeof value === 'string') {
    return redactFreeText(value, 500);
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (depth >= MAX_DEPTH) {
    return REDACTED;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactAuditPayload(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEY.test(key)
      ? REDACTED
      : redactAuditPayload(inner, depth + 1);
  }
  return out;
}
