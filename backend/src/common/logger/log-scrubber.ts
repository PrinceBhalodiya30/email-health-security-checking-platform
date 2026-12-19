/**
 * Defence in depth for secrets that end up inside *text* (messages, error
 * messages, stacks). Pino's `redact` only matches object keys, so a token that
 * was interpolated into a string needs this scrubber.
 */
const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [Redacted]'],
  [/\bBasic\s+[A-Za-z0-9+/]{8,}=*/g, 'Basic [Redacted]'],
  // Connection strings often embed credentials.
  [
    /\b(postgres(?:ql)?|mysql|rediss?|amqps?|mongodb(?:\+srv)?):\/\/[^\s'"`]+/gi,
    '$1://[Redacted]',
  ],
  [/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]+/g, '[Redacted-stripe-key]'],
  [/\bwhsec_[A-Za-z0-9]+/g, '[Redacted-webhook-secret]'],
  // JWT-shaped values.
  [
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
    '[Redacted-jwt]',
  ],
  // Session cookies by name.
  [/\b(ehp_(?:access|refresh|csrf)=)[^;\s'"]+/g, '$1[Redacted]'],
  // JSON / object text: "client_secret":"value" (HTTP SDKs keep request bodies as strings).
  [
    /("(?:password|passwd|passphrase|secret|client[_-]?secret|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|token|authorization|private[_-]?key|magic[_-]?link)"\s*:\s*)"[^"]*"/gi,
    '$1"[Redacted]"',
  ],
  // key=value pairs outside URLs (form bodies, cookies, env-style text).
  [
    /(?<![A-Za-z0-9_])((?:password|passwd|secret|client[_-]?secret|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|token)=)[^&\s;,'"`]+/gi,
    '$1[Redacted]',
  ],
  // Secret-bearing query parameters (magic links, OAuth codes, signed URLs).
  [
    /([?&](?:token|code|key|secret|signature|sig|state|access_token|refresh_token|password|magic[_-]?link|api[_-]?key)=)[^&\s'"`#]+/gi,
    '$1[Redacted]',
  ],
];

export function scrubText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** Strips the query string and fragment so tokens in URLs are never logged. */
export function pathOnly(url: string | undefined): string {
  if (!url) return '';
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}
