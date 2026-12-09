export const DNS_RESOLVER = Symbol('DNS_RESOLVER');

export interface MxRecordResult {
  exchange: string;
  priority: number;
}

export interface CaaRecordResult {
  critical: number;
  issue?: string;
  issuewild?: string;
  iodef?: string;
  contactemail?: string;
  contactphone?: string;
  tag?: string;
  value?: string;
}

export type DnsErrorCode =
  | 'NXDOMAIN'
  | 'NODATA'
  | 'SERVFAIL'
  | 'REFUSED'
  | 'TIMEOUT'
  | 'MALFORMED'
  | 'UNKNOWN';

export class DnsLookupError extends Error {
  constructor(
    public readonly code: DnsErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DnsLookupError';
  }
}

export interface TxtLookupWithMeta {
  records: string[][];
  resolver: string;
}

export interface DnsResolver {
  resolveTxt(hostname: string, timeoutMs?: number): Promise<string[][]>;
  resolvePtr?(ip: string, timeoutMs?: number): Promise<string[]>;
  resolveTxtWithMeta?(
    hostname: string,
    timeoutMs?: number,
  ): Promise<TxtLookupWithMeta>;
  resolveMx(hostname: string, timeoutMs?: number): Promise<MxRecordResult[]>;
  resolveA(hostname: string, timeoutMs?: number): Promise<string[]>;
  resolveAaaa(hostname: string, timeoutMs?: number): Promise<string[]>;
  resolveCaa(hostname: string, timeoutMs?: number): Promise<CaaRecordResult[]>;
  resolveNs(hostname: string, timeoutMs?: number): Promise<string[]>;
  resolveCname(hostname: string, timeoutMs?: number): Promise<string[]>;
}
