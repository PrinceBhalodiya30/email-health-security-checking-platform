import {
  resolveSenderIdentity,
  SenderConfidence,
} from './sender-identification';

export type SenderClassification = 'IDENTIFIED' | 'UNVERIFIED' | 'UNKNOWN';

export interface SenderRecordInput {
  provider_hint: string | null;
  source_ip: string;
  message_count: number;
  dmarc_pass: boolean;
  spf_result: string;
  dkim_result: string;
  spf_domain: string | null;
  dkim_domains: unknown;
  reverse_dns?: string | null;
  spf_aligned?: boolean;
  dkim_aligned?: boolean;
  disposition?: string;
  dmarc_reports?: { end_date: Date } | null;
}

export interface SenderGroup {
  name: string;
  confidence: SenderConfidence;
  ips: Set<string>;
  hostnames: Set<string>;
  evidence: Set<string>;
  total: number;
  passing: number;
  failing: number;
  spf: number;
  dkim: number;
  dmarc: number;
  spfAligned: number;
  dkimAligned: number;
  dispositions: { NONE: number; QUARANTINE: number; REJECT: number };
  lastSeen: Date | null;
}

export function confidenceFor(classification: string): SenderConfidence {
  if (classification === 'IDENTIFIED') return 'VERIFIED';
  return classification === 'UNVERIFIED' ? 'UNVERIFIED' : 'UNKNOWN';
}

export function classificationFor(
  confidence: SenderConfidence,
): SenderClassification {
  if (confidence === 'VERIFIED') return 'IDENTIFIED';
  return confidence === 'UNVERIFIED' ? 'UNVERIFIED' : 'UNKNOWN';
}

function applyRecordToSenderGroup(
  current: SenderGroup,
  record: SenderRecordInput,
): void {
  current.ips.add(record.source_ip);
  if (record.reverse_dns) current.hostnames.add(record.reverse_dns);
  current.total += record.message_count;
  if (record.dmarc_pass) {
    current.passing += record.message_count;
    current.dmarc += record.message_count;
  } else {
    current.failing += record.message_count;
  }
  if (record.spf_result === 'PASS') current.spf += record.message_count;
  if (record.dkim_result === 'PASS') current.dkim += record.message_count;
  if (record.spf_aligned) current.spfAligned += record.message_count;
  if (record.dkim_aligned) current.dkimAligned += record.message_count;
  if (
    record.disposition === 'NONE' ||
    record.disposition === 'QUARANTINE' ||
    record.disposition === 'REJECT'
  ) {
    current.dispositions[record.disposition] += record.message_count;
  }
  const seen = record.dmarc_reports?.end_date ?? null;
  if (seen && (!current.lastSeen || seen > current.lastSeen)) {
    current.lastSeen = seen;
  }
  if (record.spf_domain) current.evidence.add(`SPF: ${record.spf_domain}`);
  const dkimDomains = Array.isArray(record.dkim_domains)
    ? (record.dkim_domains as string[])
    : [];
  for (const d of dkimDomains) {
    current.evidence.add(`DKIM: ${d}`);
  }
}

/** Groups raw report records by resolved sender identity. */
export function groupSenderRecords(
  records: SenderRecordInput[],
): Map<string, SenderGroup> {
  const grouped = new Map<string, SenderGroup>();
  for (const record of records) {
    const identity = resolveSenderIdentity(record);
    const current = grouped.get(identity.key) ?? {
      name: identity.name,
      confidence: identity.confidence,
      ips: new Set<string>(),
      hostnames: new Set<string>(),
      evidence: new Set<string>(),
      total: 0,
      passing: 0,
      failing: 0,
      spf: 0,
      dkim: 0,
      dmarc: 0,
      spfAligned: 0,
      dkimAligned: 0,
      dispositions: { NONE: 0, QUARANTINE: 0, REJECT: 0 },
      lastSeen: null as Date | null,
    };
    applyRecordToSenderGroup(current, record);
    grouped.set(identity.key, current);
  }
  return grouped;
}
