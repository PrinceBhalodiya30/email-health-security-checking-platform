/**
 * Evidence frozen into the Done for You completion report (pure, no framework).
 *
 * Everything here is derived from recorded scans or entered by staff. It never states that a
 * check passed unless a scan recorded PASS, and a platform with no staff evidence is listed as
 * "no evidence recorded" rather than assumed done (AGENTS.md §8).
 */

export const MAX_DNS_CHANGES = 40;
export const MAX_OUTSTANDING = 30;
const MAX_VALUE_CHARS = 300;
const MAX_VALUES_PER_RECORD = 6;

export interface ObservedRecord {
  name: string;
  type: string;
  rcode: string | null;
  /** Answer strings as observed (for TXT, the joined text). */
  answers: string[];
}

export type DnsChangeKind = 'ADDED' | 'REMOVED' | 'CHANGED';

export interface DnsChange {
  name: string;
  type: string;
  change: DnsChangeKind;
  before: string[];
  after: string[];
}

export interface DnsEvidence {
  /** Changes between what the two scans observed. Not a log of edits made by the team. */
  changes: DnsChange[];
  truncated: boolean;
  /** Always shown with the diff so it is not read as a guarantee. */
  note: string;
}

/** One DNS edit made by us in the customer's Cloudflare zone and verified (before/after values). */
export interface AppliedDnsChange {
  at: string;
  action: string;
  service: string | null;
  records: {
    op: string;
    type: string;
    name: string;
    before: string | null;
    after: string | null;
  }[];
}

/** Turns stored `cloudflare_dns_changes` rows into a bounded, sanitised list for the report. */
export function appliedDnsChanges(
  rows: readonly {
    created_at: Date;
    action: string;
    service: string | null;
    changes: unknown;
  }[],
): AppliedDnsChange[] {
  return rows.slice(0, 20).map((r) => ({
    at: r.created_at.toISOString(),
    action: r.action,
    service: r.service,
    records: (Array.isArray(r.changes) ? r.changes : [])
      .slice(0, 20)
      .flatMap((c: unknown) => {
        if (!c || typeof c !== 'object') return [];
        const o = c as Record<string, unknown>;
        if (o.op === 'noop') return [];
        const str = (v: unknown) => (typeof v === 'string' ? clean(v) : null);
        return [
          {
            op: typeof o.op === 'string' ? o.op : 'change',
            type: typeof o.type === 'string' ? o.type : '',
            name: typeof o.name === 'string' ? clean(o.name) : '',
            before: str(o.before),
            after: str(o.after),
          },
        ];
      }),
  }));
}

export const DNS_EVIDENCE_NOTE =
  'Compares the DNS records seen by the before-scan and the after-scan. It shows what changed in public DNS between the two scans, which may include changes not made by us.';

export interface OutstandingItem {
  checkType: string;
  /** WARNING and FAIL are findings; NOT_ASSESSED means the check could not be run. */
  status: 'FAIL' | 'WARNING' | 'NOT_ASSESSED';
  summary: string | null;
}

export interface PlatformEvidence {
  platform: string;
  /** What staff confirmed and where; empty when none was recorded. */
  note: string | null;
  recordedAt: string | null;
}

function clean(value: string): string {
  const flat = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > MAX_VALUE_CHARS
    ? `${flat.slice(0, MAX_VALUE_CHARS - 3)}...`
    : flat;
}

/** Normalises the stored `answers` JSON (strings or arrays of strings) into strings. */
export function answersToStrings(answers: unknown): string[] {
  if (!Array.isArray(answers)) return [];
  const out: string[] = [];
  for (const a of answers) {
    if (typeof a === 'string') out.push(a);
    else if (Array.isArray(a))
      out.push(a.filter((x) => typeof x === 'string').join(''));
    else if (a && typeof a === 'object') {
      const rec = a as Record<string, unknown>;
      const v = rec.data ?? rec.value ?? rec.exchange ?? rec.text;
      if (typeof v === 'string') out.push(v);
      else if (Array.isArray(v))
        out.push(v.filter((x) => typeof x === 'string').join(''));
      else out.push(JSON.stringify(a));
    }
  }
  return out;
}

const DEFINITIVE_RCODES = new Set(['NOERROR', 'NODATA', 'NXDOMAIN']);

/** A missing record is fine (nothing was queried); a record with an unclear outcome is not. */
function definitive(r: ObservedRecord | undefined): boolean {
  return !r || r.rcode === null || DEFINITIVE_RCODES.has(r.rcode);
}

function key(r: ObservedRecord): string {
  return `${r.name.toLowerCase()}|${r.type.toUpperCase()}`;
}

function collapse(records: ObservedRecord[]): Map<string, ObservedRecord> {
  const map = new Map<string, ObservedRecord>();
  for (const r of records) {
    const k = key(r);
    const existing = map.get(k);
    if (existing) {
      existing.answers = [...new Set([...existing.answers, ...r.answers])];
    } else {
      map.set(k, { ...r, answers: [...new Set(r.answers)] });
    }
  }
  return map;
}

function shown(answers: string[]): string[] {
  return answers.slice(0, MAX_VALUES_PER_RECORD).map(clean);
}

export function diffDnsRecords(
  before: ObservedRecord[],
  after: ObservedRecord[],
): DnsEvidence {
  const b = collapse(before);
  const a = collapse(after);
  const changes: DnsChange[] = [];
  for (const k of [...new Set([...b.keys(), ...a.keys()])].sort()) {
    const was = b.get(k);
    const now = a.get(k);
    // A lookup that failed (timeout, SERVFAIL) is "unknown", not "removed": skip it.
    if (!definitive(was) || !definitive(now) || (!was && !now)) continue;
    const wasAnswers = was ? was.answers : [];
    const nowAnswers = now ? now.answers : [];
    const same =
      wasAnswers.length === nowAnswers.length &&
      [...wasAnswers].sort().every((v, i) => v === [...nowAnswers].sort()[i]);
    if (same) continue;
    const ref = (now ?? was) as ObservedRecord;
    changes.push({
      name: ref.name,
      type: ref.type.toUpperCase(),
      change:
        wasAnswers.length === 0
          ? 'ADDED'
          : nowAnswers.length === 0
            ? 'REMOVED'
            : 'CHANGED',
      before: shown(wasAnswers),
      after: shown(nowAnswers),
    });
  }
  return {
    changes: changes.slice(0, MAX_DNS_CHANGES),
    truncated: changes.length > MAX_DNS_CHANGES,
    note: DNS_EVIDENCE_NOTE,
  };
}

/** Maps stored check statuses to what is still open after the work. PASS and INFO are not listed. */
export function outstandingFromChecks(
  checks: { checkType: string; status: string; summary: string | null }[],
): { items: OutstandingItem[]; truncated: boolean } {
  const items: OutstandingItem[] = [];
  for (const c of checks) {
    const status =
      c.status === 'FAIL'
        ? 'FAIL'
        : c.status === 'WARN'
          ? 'WARNING'
          : c.status === 'SKIPPED' || c.status === 'ERROR'
            ? 'NOT_ASSESSED'
            : null;
    if (!status) continue;
    items.push({
      checkType: c.checkType,
      status,
      summary: c.summary ? clean(c.summary) : null,
    });
  }
  const order = { FAIL: 0, WARNING: 1, NOT_ASSESSED: 2 } as const;
  items.sort(
    (x, y) =>
      order[x.status] - order[y.status] ||
      x.checkType.localeCompare(y.checkType),
  );
  return {
    items: items.slice(0, MAX_OUTSTANDING),
    truncated: items.length > MAX_OUTSTANDING,
  };
}

export interface StaffPlatformNote {
  platform: string;
  note: string;
  recordedAt: string;
}

/** One row per platform in scope; a platform with no staff note says so explicitly. */
export function buildPlatformEvidence(
  platformsInScope: readonly string[],
  notes: readonly StaffPlatformNote[],
): PlatformEvidence[] {
  const byPlatform = new Map(notes.map((n) => [n.platform, n]));
  return platformsInScope.map((platform) => {
    const n = byPlatform.get(platform);
    return {
      platform,
      note: n?.note ? clean(n.note) : null,
      recordedAt: n?.recordedAt ?? null,
    };
  });
}

export function platformNotesFromMetadata(
  meta: Record<string, unknown>,
): StaffPlatformNote[] {
  const raw = meta.platformEvidence;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    if (!r || typeof r !== 'object') return [];
    const o = r as Record<string, unknown>;
    return typeof o.platform === 'string' && typeof o.note === 'string'
      ? [
          {
            platform: o.platform,
            note: o.note,
            recordedAt: typeof o.recordedAt === 'string' ? o.recordedAt : '',
          },
        ]
      : [];
  });
}
