import { scrubText } from '../logger/log-scrubber';

export const REDACTED = '[Redacted]';

const MAX_DEPTH = 10;

/**
 * Keys that must never be written to logs or audit blobs. Matching is done on
 * the key lower-cased with `_` and `-` removed, so `client_secret`,
 * `clientSecret` and `Client-Secret` are all the same key.
 */
const SECRET_KEY =
  /(password|passwd|passphrase|secret|authorization|cookie|apikey|ciphertext|accesstoken|refreshtoken|idtoken|sessiontoken|authtoken|bearertoken|magiclink|magicurl|^token$|tokenhash|tokeniv|tokentag|privatekey|signature|credential|csrf)/;

/** Additional keys redacted in logs only (PII and message bodies); audit blobs may keep them. */
const LOG_ONLY_KEY =
  /^(email|ip|remoteaddress|textbody|htmlbody|inviteurl|verifyurl|reseturl|loginurl)$/;

function normalise(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

export function isSecretKey(key: string): boolean {
  return SECRET_KEY.test(normalise(key));
}

export interface RedactOptions {
  /** Also redact PII-ish keys (email, ip, url-with-token keys, message bodies). */
  logMode?: boolean;
  /** Scrub secret-shaped substrings inside string values. */
  scrubStrings?: boolean;
  /** Top-level keys left untouched (handled by a serializer). */
  skipKeys?: ReadonlySet<string>;
}

function errorToPlain(err: Error): Record<string, unknown> {
  const out: Record<string, unknown> = {
    type: err.name,
    message: err.message,
    stack: err.stack,
  };
  for (const key of Object.keys(err)) {
    out[key] = (err as unknown as Record<string, unknown>)[key];
  }
  if ('cause' in err && err.cause !== undefined) out.cause = err.cause;
  return out;
}

/**
 * Returns a deep copy of `value` that is safe to log: secret keys are replaced
 * by `[Redacted]` at any depth, secret-shaped substrings are scrubbed from
 * strings, errors are expanded (cause and enumerable props included),
 * circular references are cut, and depth is bounded. Never mutates the input.
 */
export function redactDeep(
  value: unknown,
  options: RedactOptions = {},
): unknown {
  const seen = new WeakSet<object>();
  const scrub = options.scrubStrings !== false;

  const walk = (v: unknown, depth: number, top: boolean): unknown => {
    if (typeof v === 'string') return scrub ? scrubText(v) : v;
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof Date) return v;
    if (Buffer.isBuffer(v)) return '[Buffer]';
    if (depth > MAX_DEPTH) return '[DepthLimit]';
    if (seen.has(v)) return '[Circular]';
    seen.add(v);
    try {
      if (Array.isArray(v))
        return v.map((item) => walk(item, depth + 1, false));
      const source: Record<string, unknown> =
        v instanceof Error ? errorToPlain(v) : (v as Record<string, unknown>);
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(source)) {
        if (top && options.skipKeys?.has(key)) {
          out[key] = child;
        } else if (
          isSecretKey(key) ||
          (options.logMode && LOG_ONLY_KEY.test(normalise(key)))
        ) {
          out[key] = REDACTED;
        } else {
          out[key] = walk(child, depth + 1, false);
        }
      }
      return out;
    } finally {
      // Allow the same object to appear twice in sibling positions.
      seen.delete(v);
    }
  };

  return walk(value, 0, true);
}
