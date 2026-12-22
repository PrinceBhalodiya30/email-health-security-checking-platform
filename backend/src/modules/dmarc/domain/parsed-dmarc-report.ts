/** The shape of an aggregate report after safe parsing, before it is stored. */
export interface ParsedDmarcRecord {
  sourceIp: string;
  messageCount: number;
  disposition: 'NONE' | 'QUARANTINE' | 'REJECT';
  spfDomain: string | null;
  spfResult: 'PASS' | 'FAIL' | 'NEUTRAL' | 'TEMPERROR' | 'PERMERROR' | 'NONE';
  /** Receiver verdict (policy_evaluated.spf); authoritative for dmarcPass. */
  spfAligned: boolean;
  /** Alignment computed locally from header_from vs SPF domain using aspf. Not persisted. */
  spfAlignedLocal: boolean;
  dkimDomains: string[];
  dkimResult: 'PASS' | 'FAIL' | 'NEUTRAL' | 'TEMPERROR' | 'PERMERROR' | 'NONE';
  /** Receiver verdict (policy_evaluated.dkim); authoritative for dmarcPass. */
  dkimAligned: boolean;
  /** Alignment computed locally from header_from vs DKIM d= domains using adkim. Not persisted. */
  dkimAlignedLocal: boolean;
  dmarcPass: boolean;
  envelopeFrom: string | null;
  headerFrom: string;
  providerHint: string | null;
  reverseDns: null;
}

export interface ParsedDmarcReport {
  orgName: string;
  reportId: string;
  beginDate: Date;
  endDate: Date;
  publishedPolicy: Record<string, unknown>;
  headerFromDomain: string;
  records: ParsedDmarcRecord[];
  xmlSha256: string;
}
