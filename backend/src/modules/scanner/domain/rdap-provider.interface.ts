export const RDAP_PROVIDER = Symbol('RDAP_PROVIDER');

export type RdapLookupStatus =
  'FOUND' | 'NOT_FOUND' | 'REDACTED' | 'UNSUPPORTED' | 'UNAVAILABLE' | 'ERROR';

export interface RdapLookupResult {
  status: RdapLookupStatus;
  source: string;
  observedAt: Date;
  expiresAt: string | null;
  registeredAt?: string | null;
  registrar: string | null;
  domainStatus: string[];
  reason: string | null;
}

export interface RdapProvider {
  lookupDomain(domain: string): Promise<RdapLookupResult>;
}
