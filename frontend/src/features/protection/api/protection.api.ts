import { PaginatedResponse } from '@/components/ui/pagination';
import { apiRequest } from '@/lib/api/client';

export type DomainVerificationLifecycleStatus =
  | 'PENDING'
  | 'VERIFIED'
  | 'EXPIRED'
  | 'FAILED'
  | 'TEMPORARILY_UNAVAILABLE';

export interface DomainVerificationStatusResponse {
  domainId: string;
  domain: string;
  verificationStatus: DomainVerificationLifecycleStatus;
  method: string;
  txtName: string;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  failureCount: number;
  graceUntil: string | null;
  hasActiveChallenge: boolean;
  challengeExpiresAt: string | null;
}

export interface MonitoringFindingItem {
  id: string;
  monitoringDomainId: string;
  monitoringHistoryId: string | null;
  scanId: string | null;
  checkType: string;
  classification:
    | 'CONFIRMED_CHANGE'
    | 'SECURITY_DEGRADATION'
    | 'SECURITY_IMPROVEMENT'
    | 'TEMPORARY_LOOKUP_FAILURE'
    | 'ASSESSMENT_UNAVAILABLE';
  severity: string;
  title: string;
  description: string;
  previousStatus: string | null;
  newStatus: string | null;
  previousValue: string | null;
  newValue: string | null;
  createdAt: string;
}

export interface DmarcSetupResponse {
  domainId: string;
  domain: string;
  isVerified: boolean;
  ruaAddress: string | null;
  ruaValue: string | null;
  suggestedDmarcRecord: string | null;
  rotatedAt: string | null;
  inboundConfigured: boolean;
  inboundProvider: string;
  operationalStatus: 'OPERATIONAL' | 'NOT_CONFIGURED';
  statusNote: string;
}

export interface DmarcReportListItem {
  id: string;
  domain: string;
  orgName: string;
  reportId: string;
  dateBegin: string;
  dateEnd: string;
  policy: {
    p?: string | null;
    sp?: string | null;
    pct?: number | null;
  } | null;
  recordCount: number;
  alignedCount: number;
  failedCount: number;
  processedAt: string;
}

export interface DmarcSendingSourceItem {
  id: string;
  sourceIp: string;
  classification:
    | 'KNOWN_LEGITIMATE'
    | 'NEW_SOURCE'
    | 'AUTHENTICATION_FAILURE'
    | 'SUSPICIOUS_SOURCE'
    | 'UNCLASSIFIED';
  totalMessages: number;
  spfPassCount: number;
  dkimPassCount: number;
  dmarcAlignedCount: number;
  failedCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  evidence: Record<string, unknown> | null;
}

export function fetchDomainVerificationStatus(
  orgId: string,
  domainId: string,
): Promise<DomainVerificationStatusResponse> {
  return apiRequest<DomainVerificationStatusResponse>(
    `/organisations/${orgId}/domains/${domainId}/verification`,
  );
}

export function regenerateDomainVerificationChallenge(
  orgId: string,
  domainId: string,
) {
  return apiRequest<{
    verificationId: string;
    domainId: string;
    domain: string;
    recordType?: string;
    txtName: string;
    txtValue: string;
    expiresAt: string;
  }>(`/organisations/${orgId}/domains/${domainId}/verification/regenerate`, {
    method: 'POST',
  });
}

export function fetchMonitoringFindings(
  orgId: string,
  domainId: string,
  page: number,
  limit = 10,
): Promise<PaginatedResponse<MonitoringFindingItem>> {
  return apiRequest<PaginatedResponse<MonitoringFindingItem>>(
    `/organisations/${orgId}/domains/${domainId}/monitoring/findings?page=${page}&limit=${limit}`,
  );
}

export function fetchDmarcSetup(
  orgId: string,
  domainId: string,
): Promise<DmarcSetupResponse> {
  return apiRequest<DmarcSetupResponse>(
    `/organisations/${orgId}/domains/${domainId}/dmarc/setup`,
  );
}

export function rotateDmarcSetup(
  orgId: string,
  domainId: string,
): Promise<DmarcSetupResponse> {
  return apiRequest<DmarcSetupResponse>(
    `/organisations/${orgId}/domains/${domainId}/dmarc/setup/rotate`,
    { method: 'POST' },
  );
}

export function fetchDmarcReports(
  orgId: string,
  domainId: string,
  page: number,
  limit = 10,
): Promise<PaginatedResponse<DmarcReportListItem>> {
  return apiRequest<PaginatedResponse<DmarcReportListItem>>(
    `/organisations/${orgId}/domains/${domainId}/dmarc/reports?page=${page}&limit=${limit}`,
  );
}

export function fetchDmarcSources(
  orgId: string,
  domainId: string,
  page: number,
  limit = 20,
): Promise<PaginatedResponse<DmarcSendingSourceItem>> {
  return apiRequest<PaginatedResponse<DmarcSendingSourceItem>>(
    `/organisations/${orgId}/domains/${domainId}/dmarc/sources?page=${page}&limit=${limit}`,
  );
}

export type LookalikeStatus =
  | 'NEW'
  | 'REVIEWED'
  | 'DISMISSED'
  | 'REPORTED'
  | 'TAKEN_DOWN';

export interface LookalikeDomainItem {
  id: string;
  candidateDomain: string;
  kind: string;
  registeredAt: string | null;
  registrar: string | null;
  hasMx: boolean;
  hasWeb: boolean;
  status: LookalikeStatus;
  firstSeenAt: string;
  lastSeenAt: string;
}

export function fetchDomainLookalikes(
  orgId: string,
  domainId: string,
  page: number,
  limit = 10,
): Promise<PaginatedResponse<LookalikeDomainItem>> {
  return apiRequest<PaginatedResponse<LookalikeDomainItem>>(
    `/organisations/${orgId}/domains/${domainId}/monitoring/lookalikes?page=${page}&limit=${limit}`,
  );
}

export function updateLookalikeStatus(
  orgId: string,
  domainId: string,
  lookalikeId: string,
  status: LookalikeStatus,
) {
  return apiRequest<{ id: string; candidateDomain: string; status: LookalikeStatus }>(
    `/organisations/${orgId}/domains/${domainId}/monitoring/lookalikes/${lookalikeId}`,
    { method: 'PATCH', body: { status } },
  );
}
