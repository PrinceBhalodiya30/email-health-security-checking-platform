import type { DnsGuidance } from "@/features/dns-guidance/guided-dns-step";



export interface DomainDetail {
  id: string;
  name: string;
  isVerified: boolean;
  verifiedAt: string | null;
  dnsProvider: string | null;
  mailProvider: string | null;
}

export interface ChallengeResponse {
  txtName: string;
  txtValue: string;
  expiresAt: string;
}

export interface VerifyResponse {
  verified: boolean;
  status: string;
  message: string;
}

export interface MonitoringStatus {
  enabled: boolean;
  monitoringDomainId?: string;
  active: boolean;
  status?: string;
  intervalHours?: number;
  baselineScanId?: string | null;
  consecutiveFailures?: number;
  currentScore?: number | null;
  currentGrade?: string | null;
  lastState?: string;
  lastScannedAt?: string | null;
  nextScanAt?: string | null;
}

export interface MonitoringHistoryItem {
  id: string;
  score: number | null;
  deliveryScore: number | null;
  securityScore: number | null;
  grade: string;
  state: string;
  changes: Array<{
    checkType: string;
    previousStatus: string | null;
    newStatus: string;
    kind: string;
  }> | null;
  createdAt: string;
}

export interface RelatedScanItem {
  scanId: string;
  status: string;
  scoreTotal: number | null;
  grade: string | null;
  createdAt: string;
}

export interface DmarcReportingAddress {
  inboundConfigured?: boolean;
  reportingAddress: string | null;
  domain: string;
  instructions: string;
}

export interface DmarcImport {
  id: string;
  status: "RECEIVED" | "QUEUED" | "PROCESSING" | "PROCESSED" | "DUPLICATE" | "FAILED";
  originalName: string;
  source: "MANUAL_UPLOAD" | "INBOUND_EMAIL";
  errorCode: string | null;
  errorDetail: string | null;
  receivedAt: string;
  processedAt: string | null;
}

export interface DmarcSender {
  id: string;
  providerName: string;
  sourceIps: string[];
  messageCount: number;
  passingMessages: number;
  failingMessages: number;
  classification: "IDENTIFIED" | "UNKNOWN" | "UNVERIFIED";
  spfPassCount: number;
  dkimPassCount: number;
  dmarcPassCount: number;
  spfAlignedCount: number;
  dkimAlignedCount: number;
  receiverDecisions: { NONE: number; QUARANTINE: number; REJECT: number };
  reverseDns: string[];
  countsAsLegitimate: boolean;
  recommendation: string;
  evidence: Record<string, unknown>;
  status: "UNREVIEWED" | "APPROVED" | "BLOCKED" | "IGNORED";
  lastSeenAt: string;
}

export interface DmarcReadiness {
  status: "INSUFFICIENT_DATA" | "ACTION_REQUIRED" | "READY_FOR_QUARANTINE" | "READY_FOR_REJECT";
  currentPolicy: string;
  coverageDays: number;
  identifiedSenders: number;
  passingSenders: number;
  failingSenders: number;
  unknownSenders: number;
  fixSendersFirst: number;
  blockedSenders: number;
  recommendedNextPolicy: "quarantine" | "reject" | null;
  actionableSenders?: Array<{
    id: string;
    providerName: string;
    status: string;
    failingMessages: number;
    reason: string;
    recommendation?: string | null;
  }>;
  requirements?: Array<{ key: string; label: string; met: boolean; detail: string | null }>;
  nextSteps?: string[];
}

export interface DmarcLiveStatus {
  state: "NOT_PUBLISHED" | "PUBLISHED_NO_REPORTING_ADDRESS" | "ACTIVE" | "CHECK_FAILED";
  currentPolicy: "none" | "quarantine" | "reject" | null;
  includesReportingAddress: boolean;
  reportingAddressExpected: boolean;
  reportsProcessed: number;
  firstReportReceivedAt: string | null;
  lastReportReceivedAt: string | null;
  checkedAt: string;
}

export interface DmarcSetup {
  guidance: DnsGuidance;
  inboundConfigured?: boolean;
  recordType: string;
  host: string;
  reportingAddress: string | null;
  currentRecord: string | null;
  newRecord: string | null;
  malformedRecord?: boolean;
  warning?: string | null;
  validation?: { valid: boolean; errors: string[]; warnings: string[] };
  copyAllowed?: boolean;
  externalReportAuthorization?: { required: boolean; verified: boolean | null };
  instructions: string;
}

export interface DomainAlertItem {
  id: string;
  type: string;
  severity: string;
  lifecycleStatus: "OPEN" | "ACKNOWLEDGED" | "RESOLVED" | "DISMISSED";
  title: string;
  body: string;
  recommendedAction: string | null;
  relatedScanId: string | null;
  createdAt: string;
}

