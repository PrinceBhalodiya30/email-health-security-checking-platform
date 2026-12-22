import { apiRequest } from '@/lib/api/client';

export interface EmailHeaderCheck {
  code:
    | 'SPF'
    | 'DKIM'
    | 'DMARC'
    | 'ALIGNMENT'
    | 'DOMAIN_MATCH'
    | 'SPAM'
    | 'TLS'
    | 'REPLY_TO'
    | 'UNSUBSCRIBE';
  title: string;
  status: 'PASS' | 'WARN' | 'FAIL' | 'INFO';
  summary: string;
  detail: string | null;
}

export interface EmailTestSummary {
  id: string;
  domainId: string | null;
  domainName: string | null;
  fromAddress: string | null;
  subject: string | null;
  status: 'QUEUED' | 'WAITING' | 'RECEIVED' | 'EXPIRED' | 'FAILED';
  placement: 'INBOX' | 'SPAM' | 'UNKNOWN';
  spfAuth: string | null;
  dkimAuth: string | null;
  dmarcAuth: string | null;
  score: number | null;
  summary: string | null;
  receivedAt: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface EmailTestDetail extends EmailTestSummary {
  headers: {
    spfAuth: string | null;
    dkimAuth: string | null;
    dmarcAuth: string | null;
    spfDomain: string | null;
    dkimDomain: string | null;
    dkimSelector: string | null;
    returnPath: string | null;
    fromDomain: string | null;
    sendingIp: string | null;
    dmarcAlignment: { spfAligned: boolean; dkimAligned: boolean; dmarcAligned: boolean } | null;
    receivedChain: Array<{ raw: string; hasTls: boolean; ip: string | null }> | null;
    rawPurgedAt: string | null;
    score: number | null;
    summary: string | null;
    checks: EmailHeaderCheck[];
  } | null;
}

export interface CreateEmailTestResponse {
  id: string;
  domainId: string | null;
  status: string;
  placement: string;
  testAddress: string | null;
  inboundConfigured: boolean;
  expiresAt: string;
  createdAt: string;
}

export function createEmailTest(workspaceId: string, domainId?: string) {
  return apiRequest<CreateEmailTestResponse>(`/workspaces/${workspaceId}/email-tests`, {
    method: 'POST',
    body: domainId ? { domainId } : {},
  });
}

export function listEmailTests(workspaceId: string, page = 1, limit = 20) {
  return apiRequest<{
    items: EmailTestSummary[];
    total: number;
    page: number;
    limit: number;
  }>(`/workspaces/${workspaceId}/email-tests?page=${page}&limit=${limit}`);
}

export function getEmailTest(workspaceId: string, testId: string) {
  return apiRequest<EmailTestDetail>(`/workspaces/${workspaceId}/email-tests/${testId}`);
}

export function deleteEmailTest(workspaceId: string, testId: string) {
  return apiRequest<{ deleted: true; id: string }>(
    `/workspaces/${workspaceId}/email-tests/${testId}`,
    { method: 'DELETE' },
  );
}
