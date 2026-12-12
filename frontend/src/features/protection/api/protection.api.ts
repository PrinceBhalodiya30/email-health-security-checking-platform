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

export function fetchDomainVerificationStatus(
  domainId: string,
): Promise<DomainVerificationStatusResponse> {
  return apiRequest<DomainVerificationStatusResponse>(
    `/domains/${domainId}/verification`,
  );
}

export function regenerateDomainVerificationChallenge(domainId: string) {
  return apiRequest<{
    verificationId: string;
    domainId: string;
    domain: string;
    recordType?: string;
    txtName: string;
    txtValue: string;
    expiresAt: string;
  }>(`/domains/${domainId}/verification/regenerate`, {
    method: 'POST',
  });
}

export function fetchMonitoringFindings(
  domainId: string,
  page: number,
  limit = 10,
): Promise<PaginatedResponse<MonitoringFindingItem>> {
  return apiRequest<PaginatedResponse<MonitoringFindingItem>>(
    `/domains/${domainId}/monitoring/findings?page=${page}&limit=${limit}`,
  );
}

export type LookalikeStatus =
  | 'NEW'
  | 'REVIEWED'
  | 'DISMISSED'
  | 'REPORTED'
  | 'TAKEN_DOWN'
  | 'OWNED';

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
  domainId: string,
  page: number,
  limit = 10,
): Promise<PaginatedResponse<LookalikeDomainItem>> {
  return apiRequest<PaginatedResponse<LookalikeDomainItem>>(
    `/domains/${domainId}/monitoring/lookalikes?page=${page}&limit=${limit}`,
  );
}

export function updateLookalikeStatus(
  domainId: string,
  lookalikeId: string,
  status: LookalikeStatus,
) {
  return apiRequest<{ id: string; candidateDomain: string; status: LookalikeStatus }>(
    `/domains/${domainId}/monitoring/lookalikes/${lookalikeId}`,
    { method: 'PATCH', body: { status } },
  );
}
