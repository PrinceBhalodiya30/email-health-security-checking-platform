import { apiRequest } from '@/lib/api/client';

export interface Branding {
  companyName: string | null;
  logoUrl: string | null;
  brandColor: string | null;
  reportFooter: string | null;
}

export const fetchBranding = (workspaceId: string) =>
  apiRequest<Branding>(`/workspaces/${workspaceId}/branding`);

export const saveBranding = (workspaceId: string, body: Branding) =>
  apiRequest<Branding>(`/workspaces/${workspaceId}/branding`, {
    method: 'PUT',
    body,
  });

export interface ReportLink {
  id: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastViewedAt: string | null;
  status: 'ACTIVE' | 'EXPIRED' | 'REVOKED';
}

export const fetchReportLinks = (domainId: string) =>
  apiRequest<ReportLink[]>(`/domains/${domainId}/report-links`);

export const createReportLink = (domainId: string, expiresInDays: number) =>
  apiRequest<{ id: string; token: string; path: string; expiresAt: string }>(
    `/domains/${domainId}/report-links`,
    { method: 'POST', body: { expiresInDays } },
  );

export const revokeReportLink = (domainId: string, linkId: string) =>
  apiRequest<{ id: string; status: 'REVOKED' }>(
    `/domains/${domainId}/report-links/${linkId}`,
    { method: 'DELETE' },
  );

export type PublicCheckStatus =
  | 'PASS'
  | 'WARN'
  | 'FAIL'
  | 'INFO'
  | 'NOT_ASSESSED';

export interface PublicBrandedReport {
  branding: Branding;
  domain: string;
  generatedAt: string;
  latest: {
    scannedAt: string | null;
    score: number | null;
    grade: string | null;
    checks: Array<{
      type: string;
      status: PublicCheckStatus;
      summary: string | null;
    }>;
  } | null;
  history: Array<{
    scannedAt: string | null;
    score: number | null;
    grade: string | null;
  }>;
}

export const fetchPublicReport = (token: string) =>
  apiRequest<PublicBrandedReport>(
    `/public/reports/${encodeURIComponent(token)}`,
    { skipAuthRefresh: true },
  );

export interface HostedRecord {
  id: string;
  kind: 'DMARC' | 'SPF';
  policy: 'none' | 'quarantine' | 'reject' | null;
  rua: string | null;
  services: string[];
  ipRanges: string[];
  linkedRecordIds: string[];
  renderedValue: string;
  lookupCount: number;
  version: number;
  active: boolean;
  hostedHost: string;
  setup: { type: 'CNAME' | 'TXT'; host: string; value: string };
  connection: { status: string; checkedAt: string } | null;
}

export const fetchHostedRecords = (domainId: string) =>
  apiRequest<HostedRecord[]>(`/domains/${domainId}/hosted-dns`);

export const fetchHostedServices = (domainId: string) =>
  apiRequest<Array<{ key: string; label: string }>>(
    `/domains/${domainId}/hosted-dns/services`,
  );

export const saveHostedDmarc = (
  domainId: string,
  body: { policy: 'none' | 'quarantine' | 'reject'; rua?: string },
) =>
  apiRequest<HostedRecord>(`/domains/${domainId}/hosted-dns/dmarc`, {
    method: 'PUT',
    body,
  });

export const saveHostedSpf = (
  domainId: string,
  body: { services: string[]; ipRanges: string[]; linkedRecordIds: string[] },
) =>
  apiRequest<HostedRecord>(`/domains/${domainId}/hosted-dns/spf`, {
    method: 'PUT',
    body,
  });

export const disableHosted = (domainId: string, kind: 'DMARC' | 'SPF') =>
  apiRequest<{ id: string; active: false }>(
    `/domains/${domainId}/hosted-dns/${kind}`,
    { method: 'DELETE' },
  );

export interface HostedCheckResult {
  status: 'CONNECTED' | 'MISSING' | 'MISPOINTED' | 'ERROR';
  checkedAt: string;
}

/** Live check: does DNS point at the hosted record right now? */
export const checkHostedRecord = (domainId: string, kind: 'DMARC' | 'SPF') =>
  apiRequest<HostedCheckResult>(`/domains/${domainId}/hosted-dns/${kind}/check`, {
    method: 'POST',
  });

export interface CloudflareConnection {
  id: string;
  label: string;
  authType: 'API_TOKEN' | 'OAUTH';
  tokenLast4: string | null;
  lastVerifiedAt: string | null;
  tokenExpiresAt: string | null;
  zoneCount: number | null;
}

export interface CloudflareStatus {
  configured: boolean;
  /** Sign in with Cloudflare is set up on the server. */
  oauthAvailable: boolean;
  connected: boolean;
  tokenLast4: string | null;
  lastVerifiedAt: string | null;
  connections: CloudflareConnection[];
}

export type CloudflareAction =
  | 'SPF_ADD_SERVICE'
  | 'SPF_USE_HOSTED'
  | 'DMARC_USE_HOSTED'
  | 'DMARC_SET_POLICY'
  | 'DKIM_ADD_RECORD'
  | 'CUSTOM_DNS_RECORD';

export const ACTION_LABEL: Record<CloudflareAction, string> = {
  SPF_USE_HOSTED: 'Use hosted SPF',
  DMARC_USE_HOSTED: 'Use hosted DMARC',
  SPF_ADD_SERVICE: 'Add sending service to SPF',
  DMARC_SET_POLICY: 'Set DMARC policy',
  DKIM_ADD_RECORD: 'Add DKIM record',
  CUSTOM_DNS_RECORD: 'Custom TXT/CNAME/MX record',
};

/** Input for the actions that need more than a service name. */
export interface FixParams {
  policy?: 'none' | 'quarantine' | 'reject';
  rua?: string;
  selector?: string;
  recordType?: 'TXT' | 'CNAME' | 'MX';
  name?: string;
  value?: string;
  priority?: number;
}

export interface DnsChange {
  op: 'noop' | 'create' | 'update' | 'delete';
  type: string;
  name: string;
  before?: string;
  after?: string;
  priority?: number;
  reason?: string;
}

export interface CloudflarePlan {
  zone: string;
  blocked: string | null;
  params?: FixParams | null;
  changes: DnsChange[];
}

export const fetchCloudflareStatus = (workspaceId: string) =>
  apiRequest<CloudflareStatus>(`/workspaces/${workspaceId}/cloudflare`);

export const connectCloudflare = (
  workspaceId: string,
  token: string,
  label?: string,
) =>
  apiRequest<CloudflareStatus & { accessibleZones: number }>(`/workspaces/${workspaceId}/cloudflare`, {
    method: 'PUT',
    body: { token, label: label || undefined },
  });

/** Returns the Cloudflare sign-in URL to send the browser to. */
export const startCloudflareOAuth = (workspaceId: string, label?: string) =>
  apiRequest<{ url: string; expiresInSeconds: number }>(
    `/workspaces/${workspaceId}/cloudflare/oauth/start${
      label ? `?label=${encodeURIComponent(label)}` : ''
    }`,
  );

export const disconnectCloudflare = (
  workspaceId: string,
  connectionId?: string,
) =>
  apiRequest<{ connected: boolean }>(
    `/workspaces/${workspaceId}/cloudflare${
      connectionId ? `?connectionId=${encodeURIComponent(connectionId)}` : ''
    }`,
    { method: 'DELETE' },
  );

export const planCloudflareFix = (
  domainId: string,
  body: { action: CloudflareAction; service?: string } & FixParams,
) =>
  apiRequest<CloudflarePlan>(`/domains/${domainId}/cloudflare/plan`, {
    method: 'POST',
    body,
  });

export type CloudflareChangeStatus =
  | 'PENDING'
  | 'VERIFIED'
  | 'VERIFICATION_PENDING'
  | 'FAILED';

export interface CloudflareApplyResult {
  id: string | null;
  /** UNCHANGED: the record already had the intended value; nothing was written. */
  status: 'VERIFIED' | 'VERIFICATION_PENDING' | 'UNCHANGED';
  applied: number;
  changes: CloudflarePlan['changes'];
  verification: {
    verified: boolean;
    unrelatedUnchanged: boolean;
    problems: string[];
    /** Informational: does public DNS already serve the new value? */
    publicDns?: 'MATCHES' | 'NOT_YET' | 'UNKNOWN';
  } | null;
  note?: string | null;
}

export const applyCloudflareFix = (
  domainId: string,
  body: { action: CloudflareAction; service?: string } & FixParams,
) =>
  apiRequest<CloudflareApplyResult>(`/domains/${domainId}/cloudflare/apply`, {
    method: 'POST',
    body: { ...body, confirm: true },
  });

export interface CloudflareDomainState {
  configured: boolean;
  oauthAvailable: boolean;
  connected: boolean;
  tokenLast4: string | null;
  lastVerifiedAt: string | null;
  /** The connection this domain's zone is bound to (or the only one). */
  connectionId: string | null;
  connectionLabel: string | null;
  connections: CloudflareConnection[];
  domainName: string;
  domainVerified: boolean;
  zone: { zoneId: string; zoneName: string; verifiedAt: string } | null;
}

export interface CloudflareZoneList {
  connectionId: string;
  accessibleZones: number;
  selectedZoneId: string | null;
  zones: Array<{ id: string; name: string; status: string | null }>;
}

export interface CloudflareFixOption {
  action: CloudflareAction;
  title: string;
  description: string;
  needsService: boolean;
  recommended: boolean;
  available: boolean;
  unavailableReason: string | null;
}

export interface CloudflareFixList {
  services: Array<{ key: string; label: string }>;
  fixes: CloudflareFixOption[];
}

export interface CloudflareHistoryItem {
  id: string;
  action: CloudflareAction | 'DNS_ROLLBACK';
  service: string | null;
  zoneName: string;
  status: CloudflareChangeStatus;
  error: string | null;
  changes: DnsChange[];
  appliedBy: string;
  viaProposal: boolean;
  isRollback: boolean;
  canRollback: boolean;
  revertedAt: string | null;
  revertedByChangeId: string | null;
  createdAt: string;
  completedAt: string | null;
  verifiedAt: string | null;
}

export const fetchCloudflareDomainState = (domainId: string) =>
  apiRequest<CloudflareDomainState>(`/domains/${domainId}/cloudflare`);

export const fetchCloudflareZones = (domainId: string, connectionId?: string) =>
  apiRequest<CloudflareZoneList>(
    `/domains/${domainId}/cloudflare/zones${
      connectionId ? `?connectionId=${encodeURIComponent(connectionId)}` : ''
    }`,
  );

export const selectCloudflareZone = (
  domainId: string,
  zoneId: string,
  connectionId?: string,
) =>
  apiRequest<{
    zone: { zoneId: string; zoneName: string };
    connectionId: string;
    permissions: { dnsRead: boolean; dnsEdit: boolean | null };
  }>(`/domains/${domainId}/cloudflare/zone`, {
    method: 'PUT',
    body: { zoneId, connectionId },
  });

/** Restores the records a change touched; refused if they changed since. */
export const rollbackCloudflareChange = (domainId: string, changeId: string) =>
  apiRequest<CloudflareApplyResult>(
    `/domains/${domainId}/cloudflare/changes/${changeId}/rollback`,
    { method: 'POST', body: {} },
  );

export const fetchCloudflareFixes = (domainId: string) =>
  apiRequest<CloudflareFixList>(`/domains/${domainId}/cloudflare/fixes`);

export const fetchCloudflareHistory = (domainId: string) =>
  apiRequest<CloudflareHistoryItem[]>(`/domains/${domainId}/cloudflare/history`);

export type FixProposalStatus =
  | 'REQUESTED'
  | 'PROPOSED'
  | 'APPLIED'
  | 'REJECTED'
  | 'EXPIRED'
  | 'FAILED'
  | 'CLOSED';

export interface FixProposal {
  id: string;
  workspaceId: string;
  workspaceName: string;
  domainId: string;
  domain: string;
  status: FixProposalStatus;
  requestNote: string | null;
  requestedBy: string;
  action: CloudflareAction | null;
  service: string | null;
  params?: FixParams | null;
  changes: DnsChange[] | null;
  /** Present only when the fix enforces DMARC (quarantine/reject); the customer must acknowledge it. */
  enforcement?: {
    policy: 'quarantine' | 'reject';
    snapshotId: string;
    readinessStatus: string;
    computedAt: string;
  } | null;
  resultNote: string | null;
  expiresAt: string | null;
  createdAt: string;
  appliedAt: string | null;
  /** The customer authorised Sendora staff to apply fixes directly. */
  adminApplyAuthorized: boolean;
  adminApplyAuthorizedAt: string | null;
  /** Applied by Sendora staff under that authorisation. */
  appliedByStaff: boolean;
}

/** Wording the customer agrees to. Keep in step with ADMIN_APPLY_CONSENT_VERSION on the server. */
export const ADMIN_APPLY_CONSENT_TEXT =
  'I authorise the Sendora team to apply email authentication DNS fixes directly to my connected Cloudflare zone for this domain.';

export const requestDnsHelp = (
  domainId: string,
  note: string,
  allowAdminApply = false,
) =>
  apiRequest<FixProposal>(`/domains/${domainId}/fix-requests`, {
    method: 'POST',
    body: { note: note || undefined, allowAdminApply },
  });

/** Whether an open, paid Done for You job covers this domain (staff-assisted DNS help). */
export interface HelpEligibility {
  eligible: boolean;
  serviceJobId: string | null;
}

export const fetchHelpEligibility = (domainId: string) =>
  apiRequest<HelpEligibility>(`/domains/${domainId}/fix-requests/eligibility`);

export const fetchFixProposals = (workspaceId: string) =>
  apiRequest<FixProposal[]>(`/workspaces/${workspaceId}/fix-proposals`);

export const decideFixProposal = (
  workspaceId: string,
  id: string,
  decision: 'approve' | 'reject',
  ack?: { policy: string; snapshotId: string },
) =>
  apiRequest<FixProposal>(
    `/workspaces/${workspaceId}/fix-proposals/${id}/${decision}`,
    { method: 'POST', body: ack ?? {} },
  );

export interface AdminDnsFixCheck {
  type: 'SPF' | 'DKIM' | 'DMARC';
  status: string | null;
  summary: string | null;
  records: string[];
}

export type AdminDnsFixBilling = 'DFY' | 'INACTIVE' | 'UNLINKED';

export interface AdminDnsFix extends FixProposal {
  domainVerified: boolean;
  /** Done for You job this request is tied to; null when nobody paid for it. */
  serviceJobId: string | null;
  jobStatus: string | null;
  orderStatus: string | null;
  billing: AdminDnsFixBilling;
  cloudflare: {
    connected: boolean;
    connectionCount: number;
    connectionLabel: string | null;
    zoneBound: boolean;
    zoneName: string | null;
  };
  scan: {
    score: number | null;
    grade: string | null;
    scannedAt: string | null;
    checks: AdminDnsFixCheck[];
  } | null;
}

export interface AdminDnsFixList {
  items: AdminDnsFix[];
  total: number;
  page: number;
  pageSize: number;
  counts: Partial<Record<FixProposalStatus, number>>;
}

export const adminFetchDnsFixes = (q: {
  status?: FixProposalStatus;
  q?: string;
  serviceJobId?: string;
  billing?: 'LINKED' | 'UNLINKED';
  page?: number;
  pageSize?: number;
}) => {
  const params = new URLSearchParams();
  if (q.status) params.set('status', q.status);
  if (q.q) params.set('q', q.q);
  if (q.serviceJobId) params.set('serviceJobId', q.serviceJobId);
  if (q.billing) params.set('billing', q.billing);
  if (q.page) params.set('page', String(q.page));
  if (q.pageSize) params.set('pageSize', String(q.pageSize));
  const qs = params.toString();
  const suffix = qs ? `?${qs}` : '';
  return apiRequest<AdminDnsFixList>(`/admin/dns-fixes${suffix}`);
};

export const adminEnsureDnsFixForJob = (jobId: string) =>
  apiRequest<AdminDnsFix>(`/admin/dns-fixes/from-service-job/${jobId}`, {
    method: 'POST',
    body: {},
  });

export const adminProposeDnsFix = (
  id: string,
  body: { action: CloudflareAction; service?: string } & FixParams,
) =>
  apiRequest<FixProposal>(`/admin/dns-fixes/${id}/propose`, {
    method: 'POST',
    body,
  });

/** Exact before/after for a would-be proposal. Read-only. */
export const adminPreviewDnsFix = (
  id: string,
  body: { action: CloudflareAction; service?: string } & FixParams,
) =>
  apiRequest<CloudflarePlan>(`/admin/dns-fixes/${id}/preview`, {
    method: 'POST',
    body,
  });

/** Applies exactly the previewed diff. Only works when the customer authorised it. */
export const adminApplyDnsFix = (
  id: string,
  body: { action: CloudflareAction; service?: string } & FixParams,
  expectedChanges: DnsChange[],
) =>
  apiRequest<FixProposal>(`/admin/dns-fixes/${id}/apply`, {
    method: 'POST',
    body: { ...body, expectedChanges },
  });

export const adminCloseDnsFix = (id: string, note: string) =>
  apiRequest<FixProposal>(`/admin/dns-fixes/${id}/close`, {
    method: 'POST',
    body: { note: note || undefined },
  });
