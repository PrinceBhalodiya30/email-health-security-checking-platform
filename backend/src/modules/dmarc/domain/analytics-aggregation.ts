import {
  resolveSenderIdentity,
  SenderConfidence,
} from './sender-identification';

/** Raw SQL SUM/COUNT results arrive as bigint or number depending on the driver. */
export type SqlCount = bigint | number | null;

export interface AnalyticsRow {
  day: Date;
  source_ip: string;
  provider_hint: string | null;
  reverse_dns: string | null;
  spf_result: string;
  dkim_result: string;
  dmarc_pass: boolean;
  disposition: string;
  messages: SqlCount;
}

export interface AnalyticsSourceBucket {
  name: string;
  confidence: SenderConfidence;
  status: string;
  ips: Set<string>;
  hostnames: Set<string>;
  messages: number;
  failing: number;
  dispositions: { NONE: number; QUARANTINE: number; REJECT: number };
}

export interface AnalyticsDayBucket {
  total: number;
  pass: number;
  fail: number;
  unknown: number;
  blocked: number;
  failing: Map<string, number>;
}

export function createAnalyticsDayBucket(): AnalyticsDayBucket {
  return {
    total: 0,
    pass: 0,
    fail: 0,
    unknown: 0,
    blocked: 0,
    failing: new Map(),
  };
}

/** Window for the stats/time-series endpoints: default 30 days, clamped to 1..120 (retention). */
export function clampDays(days: number | undefined): number {
  const value = Number.isFinite(days) ? Math.trunc(days as number) : 30;
  return Math.min(Math.max(value, 1), 120);
}

export function accumulateAnalyticsRow(
  row: AnalyticsRow,
  statusByKey: Map<string, string>,
  sources: Map<string, AnalyticsSourceBucket>,
  dayMap: Map<string, AnalyticsDayBucket>,
): void {
  const messages = Number(row.messages ?? 0);
  const identity = resolveSenderIdentity(row);
  const status = statusByKey.get(identity.key) ?? 'UNREVIEWED';
  const bucket = sources.get(identity.key) ?? {
    name: identity.name,
    confidence: identity.confidence,
    status,
    ips: new Set<string>(),
    hostnames: new Set<string>(),
    messages: 0,
    failing: 0,
    dispositions: { NONE: 0, QUARANTINE: 0, REJECT: 0 },
  };
  bucket.messages += messages;
  if (!row.dmarc_pass) bucket.failing += messages;
  if (bucket.ips.size < 5) bucket.ips.add(row.source_ip);
  if (row.reverse_dns && bucket.hostnames.size < 3) {
    bucket.hostnames.add(row.reverse_dns);
  }
  if (
    row.disposition === 'NONE' ||
    row.disposition === 'QUARANTINE' ||
    row.disposition === 'REJECT'
  ) {
    bucket.dispositions[row.disposition] += messages;
  }
  sources.set(identity.key, bucket);

  const dayKey = new Date(row.day).toISOString().slice(0, 10);
  const day = dayMap.get(dayKey);
  if (!day) return;
  day.total += messages;
  if (row.dmarc_pass) {
    day.pass += messages;
  } else {
    day.fail += messages;
    const label =
      identity.confidence === 'UNKNOWN'
        ? `${identity.name} (${row.source_ip})`
        : identity.name;
    day.failing.set(label, (day.failing.get(label) ?? 0) + messages);
  }
  if (status === 'BLOCKED') day.blocked += messages;
  else if (identity.confidence === 'UNKNOWN' && status !== 'APPROVED') {
    day.unknown += messages;
  }
}
