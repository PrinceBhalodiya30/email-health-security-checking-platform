import { getRequestContext } from '../context/request-context';
import { isSecretKey } from '../security/redaction';

/** Serialized size above which a blob is replaced by a marker (audit rows are not a data store). */
export const AUDIT_JSON_MAX_CHARS = 16_000;

const REDACTED = '[REDACTED]';

function redactValue(value: unknown, depth: number): unknown {
  if (depth > 8) return '[DEPTH_LIMIT]';
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSecretKey(k) ? REDACTED : redactValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Redacts secret-looking keys and caps size. Non-object values pass through. */
export function sanitizeAuditJson<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  const redacted = redactValue(value, 0);
  let size: number;
  try {
    size = JSON.stringify(redacted)?.length ?? 0;
  } catch {
    return { truncated: true, reason: 'unserializable' } as unknown as T;
  }
  if (size > AUDIT_JSON_MAX_CHARS) {
    return { truncated: true, originalChars: size } as unknown as T;
  }
  return redacted as T;
}

export const AUDIT_ACTOR_TYPES = [
  'USER',
  'SYSTEM',
  'WORKER',
  'WEBHOOK',
] as const;
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];

/** WEBHOOK > WORKER > USER (a user id is set) > SYSTEM. */
export function deriveActorType(actorUserId: unknown): AuditActorType {
  const ctx = getRequestContext();
  if (ctx?.webhook) return 'WEBHOOK';
  if (ctx?.jobId) return 'WORKER';
  return actorUserId ? 'USER' : 'SYSTEM';
}

interface AuditContextFields {
  actor_type?: string | null;
  actor_user_id?: string | null;
  request_id?: string | null;
  before?: unknown;
  after?: unknown;
}

/**
 * Single choke point for `audit_logs` rows. Wrap the `data` of every
 * `audit_logs.create`: it fills `request_id` from the request/job context when
 * the caller did not supply one, and redacts secret-looking keys / caps the
 * size of `before` and `after`. Returns the same shape it was given, so it is
 * safe inside transactions and with either Prisma create-input form.
 *
 * Outside a request/job context it adds nothing, so unit tests and scripts are
 * unaffected.
 */
export function withAuditContext<T extends object>(data: T): T {
  const row = data as T & AuditContextFields;
  const requestId = row.request_id ?? getRequestContext()?.requestId;
  const out = { ...row };
  // Non-null actor_user_id may be a Prisma relation form; treat any value as set.
  out.actor_type ??= deriveActorType(
    row.actor_user_id ?? (row as { users?: unknown }).users,
  );
  if (requestId) out.request_id = requestId;
  if (out.before !== undefined) out.before = sanitizeAuditJson(out.before);
  if (out.after !== undefined) out.after = sanitizeAuditJson(out.after);
  return out;
}
