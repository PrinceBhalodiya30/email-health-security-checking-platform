/**
 * Plain-language state of a domain's published DMARC record, derived from live DNS.
 * Pure (no Nest/Prisma) so the customer-facing wording can be driven by stable codes.
 */
export type DmarcLiveState =
  /** No DMARC record is published. */
  | 'NOT_PUBLISHED'
  /** A record exists but does not send daily summaries to our address. */
  | 'PUBLISHED_NO_REPORTING_ADDRESS'
  /** A record exists and (where we have an address) includes it. */
  | 'ACTIVE'
  /** The DNS lookup itself failed, which says nothing about the record. */
  | 'CHECK_FAILED';

export type DmarcPolicyName = 'none' | 'quarantine' | 'reject';

export interface DmarcLiveStatus {
  state: DmarcLiveState;
  currentPolicy: DmarcPolicyName | null;
  /** Whether the published record includes our reporting address. */
  includesReportingAddress: boolean;
}

function tagMap(record: string): Map<string, string> {
  const tags = new Map<string, string>();
  for (const part of record.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    if (!tags.has(key)) tags.set(key, part.slice(eq + 1).trim());
  }
  return tags;
}

/**
 * @param record the published DMARC TXT value, or null when none was found
 * @param reportingAddress our address for this domain, or null when we do not
 *   have one (e.g. automatic receiving is off); then no address is expected.
 * @param lookupFailed true when DNS could not be queried
 */
export function evaluateDmarcLiveStatus(input: {
  record: string | null;
  reportingAddress: string | null;
  lookupFailed?: boolean;
}): DmarcLiveStatus {
  if (input.lookupFailed) {
    return {
      state: 'CHECK_FAILED',
      currentPolicy: null,
      includesReportingAddress: false,
    };
  }
  if (!input.record) {
    return {
      state: 'NOT_PUBLISHED',
      currentPolicy: null,
      includesReportingAddress: false,
    };
  }
  const tags = tagMap(input.record);
  const p = tags.get('p')?.toLowerCase();
  const currentPolicy: DmarcPolicyName | null =
    p === 'none' || p === 'quarantine' || p === 'reject' ? p : null;
  const rua = (tags.get('rua') ?? '').toLowerCase();
  const includes =
    input.reportingAddress !== null &&
    rua.includes(input.reportingAddress.toLowerCase());
  const expected = input.reportingAddress !== null;
  return {
    state: expected && !includes ? 'PUBLISHED_NO_REPORTING_ADDRESS' : 'ACTIVE',
    currentPolicy,
    includesReportingAddress: includes,
  };
}
