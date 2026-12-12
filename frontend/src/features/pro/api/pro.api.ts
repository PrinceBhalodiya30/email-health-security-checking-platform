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

export interface CloudflareStatus {
  configured: boolean;
  connected: boolean;
  tokenLast4: string | null;
  lastVerifiedAt: string | null;
}

export type CloudflareAction =
  | 'SPF_ADD_SERVICE'
  | 'SPF_USE_HOSTED'
  | 'DMARC_USE_HOSTED';

export interface CloudflarePlan {
  zone: string;
  blocked: string | null;
  changes: Array<{
    op: 'noop' | 'create' | 'update';
    type: string;
    name: string;
    before?: string;
    after: string;
    reason?: string;
  }>;
}

export const fetchCloudflareStatus = (workspaceId: string) =>
  apiRequest<CloudflareStatus>(`/workspaces/${workspaceId}/cloudflare`);

export const connectCloudflare = (workspaceId: string, token: string) =>
  apiRequest<CloudflareStatus>(`/workspaces/${workspaceId}/cloudflare`, {
    method: 'PUT',
    body: { token },
  });

export const disconnectCloudflare = (workspaceId: string) =>
  apiRequest<{ connected: false }>(`/workspaces/${workspaceId}/cloudflare`, {
    method: 'DELETE',
  });

export const planCloudflareFix = (
  domainId: string,
  body: { action: CloudflareAction; service?: string },
) =>
  apiRequest<CloudflarePlan>(`/domains/${domainId}/cloudflare/plan`, {
    method: 'POST',
    body,
  });

export const applyCloudflareFix = (
  domainId: string,
  body: { action: CloudflareAction; service?: string },
) =>
  apiRequest<{ applied: number; changes: CloudflarePlan['changes'] }>(
    `/domains/${domainId}/cloudflare/apply`,
    { method: 'POST', body: { ...body, confirm: true } },
  );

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
  changes: CloudflarePlan['changes'] | null;
  resultNote: string | null;
  expiresAt: string | null;
  createdAt: string;
  appliedAt: string | null;
}

export const requestDnsHelp = (domainId: string, note: string) =>
  apiRequest<FixProposal>(`/domains/${domainId}/fix-requests`, {
    method: 'POST',
    body: { note: note || undefined },
  });

export const fetchFixProposals = (workspaceId: string) =>
  apiRequest<FixProposal[]>(`/workspaces/${workspaceId}/fix-proposals`);

export const decideFixProposal = (
  workspaceId: string,
  id: string,
  decision: 'approve' | 'reject',
) =>
  apiRequest<FixProposal>(
    `/workspaces/${workspaceId}/fix-proposals/${id}/${decision}`,
    { method: 'POST', body: {} },
  );

export const adminFetchDnsFixes = (status?: FixProposalStatus) =>
  apiRequest<FixProposal[]>(
    `/admin/dns-fixes${status ? `?status=${status}` : ''}`,
  );

export const adminProposeDnsFix = (
  id: string,
  body: { action: CloudflareAction; service?: string },
) =>
  apiRequest<FixProposal>(`/admin/dns-fixes/${id}/propose`, {
    method: 'POST',
    body,
  });

export const adminCloseDnsFix = (id: string, note: string) =>
  apiRequest<FixProposal>(`/admin/dns-fixes/${id}/close`, {
    method: 'POST',
    body: { note: note || undefined },
  });
