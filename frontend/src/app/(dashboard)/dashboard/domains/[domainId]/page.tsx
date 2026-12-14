"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  GitCompareArrows,
  Lock,
  Pause,
  Play,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useCurrentUser } from '@/features/auth/current-user';
import {
  LIST_POLL_MS,
  LIVE_QUERY_OPTIONS,
  verificationRefetchInterval,
} from '@/features/live/polling';
import { StatusBadge } from "@/components/ui/badge";
import { Button, getButtonClassName } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Pagination, PaginatedResponse } from "@/components/ui/pagination";
import {
  MonitoringScheduleEditor,
  ScheduleDraft,
  defaultScheduleDraft,
  describeSchedule,
  scheduleDraftFromStatus,
  toSchedulePayload,
} from "@/features/protection/components/monitoring-schedule-editor";
import { DmarcAnalyticsCard } from "@/features/dmarc/dmarc-analytics";
import { ScanComparisonDrawer } from "@/features/scanner/components/scan-comparison-drawer";
import { useCreateUserScanMutation } from "@/features/scanner/hooks/use-public-scan";
import { AgencyToolsSection } from "@/features/pro/components/domain-pro-panels";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import {
  DomainVerificationStatusResponse,
  LookalikeDomainItem,
  LookalikeStatus,
  MonitoringFindingItem,
  fetchDomainLookalikes,
  fetchDomainVerificationStatus,
  fetchMonitoringFindings,
  regenerateDomainVerificationChallenge,
  updateLookalikeStatus,
} from "@/features/protection/api/protection.api";
import { ApiError, apiRequest } from "@/lib/api/client";
import { formatNextScan } from "@/lib/monitoring/format-next-scan";

interface DomainDetail {
  id: string;
  name: string;
  isVerified: boolean;
  verifiedAt: string | null;
  dnsProvider: string | null;
  mailProvider: string | null;
}

interface ChallengeResponse {
  txtName: string;
  txtValue: string;
  expiresAt: string;
}

interface VerifyResponse {
  verified: boolean;
  status: string;
  message: string;
}

interface MonitoringStatus {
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

interface MonitoringHistoryItem {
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

interface RelatedScanItem {
  scanId: string;
  status: string;
  scoreTotal: number | null;
  grade: string | null;
  createdAt: string;
}

interface DmarcReportingAddress {
  inboundConfigured?: boolean;
  reportingAddress: string | null;
  domain: string;
  instructions: string;
}

interface DmarcImport {
  id: string;
  status: "RECEIVED" | "QUEUED" | "PROCESSING" | "PROCESSED" | "DUPLICATE" | "FAILED";
  originalName: string;
  source: "MANUAL_UPLOAD" | "INBOUND_EMAIL";
  errorCode: string | null;
  errorDetail: string | null;
  receivedAt: string;
  processedAt: string | null;
}

interface DmarcSender {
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

interface DmarcReadiness {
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

interface DmarcSetup {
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

interface DomainAlertItem {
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

function getFindingBadgeStatus(
  classification: MonitoringFindingItem["classification"],
): string {
  if (classification === "SECURITY_DEGRADATION") return "FAIL";
  if (classification === "SECURITY_IMPROVEMENT") return "PASS";
  if (
    classification === "ASSESSMENT_UNAVAILABLE" ||
    classification === "TEMPORARY_LOOKUP_FAILURE"
  ) {
    return "NOT_ASSESSED";
  }
  return "WARN";
}

function getScanBadgeStatus(status: string): string {
  return status;
}

function getChallengeButtonLabel(
  isPending: boolean,
  hasChallenge: boolean,
): string {
  if (isPending) return "Generating...";
  return hasChallenge ? "Regenerate TXT Challenge" : "Generate TXT Challenge";
}

function ChallengeInstructionsBox({
  challenge,
  copiedKey,
  onCopy,
  isVerifying,
  onVerifyNow,
  canEdit,
}: Readonly<{
  challenge: ChallengeResponse;
  copiedKey: string | null;
  onCopy: (key: string, val: string) => void;
  isVerifying: boolean;
  onVerifyNow: () => void;
  canEdit: boolean;
}>) {
  return (
    <div className="space-y-3 rounded-xl border border-outline-subtle bg-surface-subtle p-4">
      <div>
        <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
          1. TXT Record Name (Host)
        </p>
        <div className="mt-1 flex items-center justify-between gap-2 rounded border border-outline bg-surface px-3 py-2 font-mono text-[12px]">
          <span>{challenge.txtName}</span>
          <button
            type="button"
            onClick={() => onCopy("name", challenge.txtName)}
            className="text-on-surface-muted hover:text-on-surface cursor-pointer"
          >
            {copiedKey === "name" ? (
              <Check className="h-3.5 w-3.5 text-pass" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>
      <div>
        <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
          2. TXT Record Value
        </p>
        <div className="mt-1 flex items-center justify-between gap-2 rounded border border-outline bg-surface px-3 py-2 font-mono text-[12px]">
          <span className="break-all">{challenge.txtValue}</span>
          <button
            type="button"
            onClick={() => onCopy("val", challenge.txtValue)}
            className="text-on-surface-muted hover:text-on-surface cursor-pointer"
          >
            {copiedKey === "val" ? (
              <Check className="h-3.5 w-3.5 text-pass" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <span className="text-[12px] text-on-surface-muted">
          Expires: {new Date(challenge.expiresAt).toLocaleString()}
        </span>
        {canEdit && (
          <Button size="sm" onClick={onVerifyNow} disabled={isVerifying}>
            {isVerifying ? "Checking DNS..." : "Verify DNS Now"}
          </Button>
        )}
      </div>
    </div>
  );
}

function VerificationCard({
  dom,
  ver,
  challenge,
  verifyMsg,
  isIssuing,
  isVerifying,
  onIssueChallenge,
  onVerifyNow,
  canEdit,
}: Readonly<{
  dom: DomainDetail | undefined;
  ver: DomainVerificationStatusResponse | undefined;
  challenge: ChallengeResponse | null;
  verifyMsg: VerifyResponse | null;
  isIssuing: boolean;
  isVerifying: boolean;
  onIssueChallenge: () => void;
  onVerifyNow: () => void;
  canEdit: boolean;
}>) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);

  const copyValue = async (key: string, val: string) => {
    setCopyError(null);
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      setCopyError("Unable to copy to clipboard. Copy the value manually.");
    }
  };

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
          <h2 className="text-[17px] font-semibold text-on-surface">
            DNS TXT Domain Ownership Verification
          </h2>
        </div>
        {canEdit && !dom?.isVerified && (
          <Button size="sm" onClick={onIssueChallenge} disabled={isIssuing}>
            {getChallengeButtonLabel(
              isIssuing,
              Boolean(challenge || ver?.hasActiveChallenge),
            )}
          </Button>
        )}
      </div>

      {copyError && (
        <p role="alert" className="mt-2 text-[12px] text-error">
          {copyError}
        </p>
      )}
      <VerificationStatusContent
        isVerified={Boolean(dom?.isVerified)}
        verifiedAt={dom?.verifiedAt ?? null}
        ver={ver}
        challenge={challenge}
        verifyMsg={verifyMsg}
        copiedKey={copiedKey}
        onCopy={copyValue}
        isVerifying={isVerifying}
        onVerifyNow={onVerifyNow}
        canEdit={canEdit}
      />
    </Card>
  );
}

function VerificationStatusContent({
  isVerified,
  verifiedAt,
  ver,
  challenge,
  verifyMsg,
  copiedKey,
  onCopy,
  isVerifying,
  onVerifyNow,
  canEdit,
}: Readonly<{
  isVerified: boolean;
  verifiedAt: string | null;
  ver: DomainVerificationStatusResponse | undefined;
  challenge: ChallengeResponse | null;
  verifyMsg: VerifyResponse | null;
  copiedKey: string | null;
  onCopy: (key: string, value: string) => void;
  isVerifying: boolean;
  onVerifyNow: () => void;
  canEdit: boolean;
}>) {
  if (isVerified) {
    return (
      <div className="mt-4 space-y-2">
        <div className="flex items-center gap-2 rounded-lg border border-pass/30 bg-pass-container p-3.5 text-[13px] text-on-pass-container">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            Ownership verified via live DNS TXT lookup
            {verifiedAt ? ` on ${new Date(verifiedAt).toLocaleString()}` : ""}.
            Monitoring and DMARC analytics are unlocked.
          </span>
        </div>
        {ver && (
          <p className="text-[12px] text-on-surface-muted">
            Status:{" "}
            <span className="font-mono font-semibold text-on-surface">
              {ver.verificationStatus}
            </span>
            {ver.lastCheckedAt
              ? ` · Last checked ${new Date(ver.lastCheckedAt).toLocaleString()}`
              : ""}
            {ver.failureCount > 0
              ? ` · Consecutive lookup misses: ${ver.failureCount}`
              : ""}
            {ver.graceUntil
              ? ` · Grace until ${new Date(ver.graceUntil).toLocaleString()}`
              : ""}
          </p>
        )}
      </div>
    );
  }

  return (
    <UnverifiedDomainContent
      ver={ver}
      challenge={challenge}
      verifyMsg={verifyMsg}
      copiedKey={copiedKey}
      onCopy={onCopy}
      isVerifying={isVerifying}
      onVerifyNow={onVerifyNow}
      canEdit={canEdit}
    />
  );
}

function UnverifiedDomainContent({
  ver,
  challenge,
  verifyMsg,
  copiedKey,
  onCopy,
  isVerifying,
  onVerifyNow,
  canEdit,
}: Readonly<{
  ver: DomainVerificationStatusResponse | undefined;
  challenge: ChallengeResponse | null;
  verifyMsg: VerifyResponse | null;
  copiedKey: string | null;
  onCopy: (key: string, value: string) => void;
  isVerifying: boolean;
  onVerifyNow: () => void;
  canEdit: boolean;
}>) {
  const activeChallengeWithoutDetails = !challenge && ver?.hasActiveChallenge;
  return (
    <div className="mt-4 space-y-4">
      <p className="text-[13px] text-on-surface-subtle">
        Signing in proves inbox access only. Publish a DNS TXT record on your
        domain to prove control before enabling continuous monitoring or DMARC
        ingestion.
      </p>
      {ver && (
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-on-surface-muted">
          <span>Verification status:</span>
          <span className="font-mono font-semibold text-on-surface">
            {ver.verificationStatus}
          </span>
          {ver.hasActiveChallenge && ver.challengeExpiresAt && (
            <span>
              · Active challenge expires{" "}
              {new Date(ver.challengeExpiresAt).toLocaleString()}
            </span>
          )}
        </div>
      )}

      {challenge && (
        <ChallengeInstructionsBox
          challenge={challenge}
          copiedKey={copiedKey}
          onCopy={onCopy}
          isVerifying={isVerifying}
          onVerifyNow={onVerifyNow}
          canEdit={canEdit}
        />
      )}

      {activeChallengeWithoutDetails && ver && (
        <div className="space-y-3 rounded-xl border border-outline-subtle bg-surface-subtle p-4">
          <div>
            <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
              Active TXT Record Name (Host)
            </p>
            <div className="mt-1 flex items-center justify-between gap-2 rounded border border-outline bg-surface px-3 py-2 font-mono text-[12px]">
              <span>{ver.txtName}</span>
              <button
                type="button"
                onClick={() => onCopy("name", ver.txtName)}
                className="text-on-surface-muted hover:text-on-surface cursor-pointer"
              >
                {copiedKey === "name" ? (
                  <Check className="h-3.5 w-3.5 text-pass" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>
          <p className="text-[12px] text-on-surface-subtle">
            {canEdit
              ? "An active verification challenge is already waiting. If you already published the TXT record in DNS, click Verify DNS Now. If you need a new token, regenerate the TXT challenge above."
              : "An active verification challenge is already waiting. A workspace member with edit access can verify it or generate a new challenge."}
          </p>
          {canEdit && <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-[12px] text-on-surface-muted">
              {ver.challengeExpiresAt
                ? `Expires: ${new Date(ver.challengeExpiresAt).toLocaleString()}`
                : ""}
            </span>
            <Button size="sm" onClick={onVerifyNow} disabled={isVerifying}>
              {isVerifying ? "Checking DNS..." : "Verify DNS Now"}
            </Button>
          </div>}
        </div>
      )}

      {verifyMsg && (
        <div
          className={`rounded-lg border p-3 text-[13px] ${
            verifyMsg.verified
              ? "border-pass/30 bg-pass-container text-on-pass-container"
              : "border-warn/30 bg-warn-container text-on-warn-container"
          }`}
        >
          <strong>{verifyMsg.status}:</strong> {verifyMsg.message}
        </div>
      )}
    </div>
  );
}

function getMonitoringStatusLabel(
  monitoring: MonitoringStatus | undefined,
): string {
  if (monitoring?.status) {
    return monitoring.status;
  }
  if (monitoring?.active) {
    return monitoring.lastState ?? "ACTIVE";
  }
  return "PAUSED";
}

function MonitoringActionControls({
  isVerified,
  canEdit,
  mon,
  isMonitorPending,
  isPreflightPending,
  schedule,
  onScheduleChange,
  onPreflight,
  onMonitorAction,
}: Readonly<{
  isVerified: boolean;
  canEdit: boolean;
  mon: MonitoringStatus | undefined;
  isMonitorPending: boolean;
  isPreflightPending: boolean;
  schedule: ScheduleDraft;
  onScheduleChange: (next: ScheduleDraft) => void;
  onPreflight: () => void;
  onMonitorAction: (action: MonitorAction) => void;
}>) {
  const [confirmDisableOpen, setConfirmDisableOpen] = useState(false);

  if (!isVerified) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-muted px-3 py-1 text-[12px] font-semibold text-on-surface-muted">
        <Lock className="h-3.5 w-3.5" /> Verify Domain First
      </span>
    );
  }

  if (!canEdit) {
    return (
      <span className="text-[12px] text-on-surface-muted">
        Monitoring status: {getMonitoringStatusLabel(mon)}. A workspace member
        with edit access can change monitoring settings.
      </span>
    );
  }

  if (!mon?.enabled) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <MonitoringScheduleEditor
          draft={schedule}
          onChange={onScheduleChange}
          disabled={isMonitorPending}
          intervalLabel="Monitoring check interval"
        />
        <Button
          size="sm"
          variant="secondary"
          onClick={onPreflight}
          disabled={isPreflightPending}
        >
          {isPreflightPending ? "Checking..." : "Run Preflight Check"}
        </Button>
        <Button
          size="sm"
          onClick={() => onMonitorAction("enable")}
          disabled={isMonitorPending}
        >
          <Play className="h-3.5 w-3.5" />
          <span>Enable Monitoring</span>
        </Button>
      </div>
    );
  }

  const action = mon.active ? "pause" : "resume";
  const ActionIcon = mon.active ? Pause : Play;
  const actionLabel = mon.active ? "Pause" : "Resume";

  return (
    <div className="w-full sm:w-auto">
      <div className="flex flex-wrap items-center gap-2">
        <MonitoringScheduleEditor
          draft={schedule}
          onChange={onScheduleChange}
          disabled={isMonitorPending}
          intervalLabel="Update monitoring check interval"
        />
        <Button
          size="sm"
          variant="secondary"
          onClick={() => onMonitorAction("updateSchedule")}
          disabled={
            isMonitorPending || schedule.intervalHours === (mon.intervalHours ?? 24)
          }
          title={
            schedule.intervalHours === (mon.intervalHours ?? 24)
              ? "Pick a different frequency to update the schedule"
              : undefined
          }
        >
          Update Schedule
        </Button>
        <Button
          size="sm"
          variant={mon.active ? "secondary" : "primary"}
          onClick={() => onMonitorAction(action)}
          disabled={isMonitorPending}
        >
          <ActionIcon className="h-3.5 w-3.5" />
          <span>{actionLabel}</span>
        </Button>
        {mon.active && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => onMonitorAction("runNow")}
            disabled={isMonitorPending}
          >
            Check Now
          </Button>
        )}
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setConfirmDisableOpen(true)}
          disabled={isMonitorPending}
        >
          Disable
        </Button>
      </div>
      <ConfirmDialog
        open={confirmDisableOpen}
        title="Disable continuous monitoring?"
        description="Scheduled checks will stop for this domain. Existing scan history will be preserved."
        confirmLabel="Disable Monitoring"
        variant="danger"
        isPending={isMonitorPending}
        onCancel={() => setConfirmDisableOpen(false)}
        onConfirm={() => {
          setConfirmDisableOpen(false);
          onMonitorAction("disable");
        }}
      />
    </div>
  );
}

interface MonitorNotice {
  kind: "success" | "error";
  text: string;
}

type MonitorAction =
  | "enable"
  | "pause"
  | "resume"
  | "disable"
  | "updateSchedule"
  | "runNow";

function MonitoringControlCard({
  isVerified,
  canEdit,
  mon,
  isLoading,
  error,
  isMonitorPending,
  isPreflightPending,
  preflightResult,
  schedule,
  notice,
  checkInProgress,
  onScheduleChange,
  onPreflight,
  onMonitorAction,
}: Readonly<{
  isVerified: boolean;
  canEdit: boolean;
  mon: MonitoringStatus | undefined;
  isLoading: boolean;
  error: unknown;
  isMonitorPending: boolean;
  isPreflightPending: boolean;
  preflightResult: Record<string, unknown> | null;
  schedule: ScheduleDraft;
  notice: MonitorNotice | null;
  checkInProgress: boolean;
  onScheduleChange: (next: ScheduleDraft) => void;
  onPreflight: () => void;
  onMonitorAction: (action: MonitorAction) => void;
}>) {
  let statusMessage: React.ReactNode = null;
  if (error) {
    statusMessage = (
      <p role="alert" className="mt-4 text-[13px] text-error">
        {error instanceof Error
          ? error.message
          : "Unable to load monitoring status."}
      </p>
    );
  } else if (isLoading) {
    statusMessage = (
      <p className="mt-4 text-[13px] text-on-surface-muted">
        Loading monitoring status...
      </p>
    );
  }

  return (
    <Card>
      <div className="flex flex-col items-start gap-3">
        <div className="flex items-center gap-2">
          <Activity className="h-5 w-5 text-primary" aria-hidden="true" />
          <h2 className="text-[17px] font-semibold text-on-surface">
            Continuous Domain Monitoring
          </h2>
        </div>
        <MonitoringActionControls
          isVerified={isVerified}
          canEdit={canEdit}
          mon={mon}
          isMonitorPending={isMonitorPending}
          isPreflightPending={isPreflightPending}
          schedule={schedule}
          onScheduleChange={onScheduleChange}
          onPreflight={onPreflight}
          onMonitorAction={onMonitorAction}
        />
      </div>

      {(mon?.enabled || mon?.monitoringDomainId) && (
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-4">
          <div className="rounded-lg bg-surface-subtle p-3">
            <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
              Protection Status
            </p>
            <p className="mt-1 font-mono text-[14px] font-bold text-on-surface">
              {getMonitoringStatusLabel(mon)}
            </p>
            <p className="mt-0.5 text-[11px] text-on-surface-muted">
              {describeSchedule(mon)}
              {mon.consecutiveFailures
                ? ` · ${mon.consecutiveFailures} failures`
                : ""}
            </p>
          </div>
          <div className="rounded-lg bg-surface-subtle p-3">
            <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
              Latest Score
            </p>
            <p className="mt-1 font-mono text-[14px] font-bold text-on-surface">
              {mon.currentScore !== null && mon.currentScore !== undefined
                ? `${mon.currentScore}/100 (${mon.currentGrade ?? "—"})`
                : "Pending first run"}
            </p>
          </div>
          <div className="rounded-lg bg-surface-subtle p-3">
            <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
              Last Checked
            </p>
            <p className="mt-1 text-[13px] text-on-surface">
              {mon.lastScannedAt
                ? new Date(mon.lastScannedAt).toLocaleString()
                : "—"}
            </p>
          </div>
          <div className="rounded-lg bg-surface-subtle p-3">
            <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
              Next Scheduled
            </p>
            <p className="mt-1 text-[13px] text-on-surface">
              {formatNextScan(mon.nextScanAt)}
            </p>
          </div>
        </div>
      )}

      {statusMessage}

      {checkInProgress && (
        <p
          role="status"
          aria-live="polite"
          className="mt-4 text-[13px] text-on-surface-muted"
        >
          Check in progress… results will appear here automatically.
        </p>
      )}

      {notice &&
        (notice.kind === "error" ? (
          <div
            role="alert"
            aria-live="polite"
            className="mt-4 rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
          >
            {notice.text}
          </div>
        ) : (
          <output
            aria-live="polite"
            className="mt-4 block rounded-lg border border-pass/30 bg-pass-container p-3 text-[13px] text-on-pass-container"
          >
            {notice.text}
          </output>
        ))}

      {preflightResult && (
        <pre className="mt-4 overflow-x-auto rounded-lg border border-outline-subtle bg-surface-subtle p-3 font-mono text-[12px] text-on-surface">
          {JSON.stringify(preflightResult, null, 2)}
        </pre>
      )}

      {mon?.status === "INACTIVE" && mon.monitoringDomainId && (
        <p className="mt-4 text-[12px] text-on-surface-muted">
          Monitoring is disabled. Saved results and schedule are kept and
          resume when you enable it again.
        </p>
      )}

    </Card>
  );
}

function FindingsCard({
  findings,
  isLoading,
  error,
  isFetching,
  page,
  limit,
  total,
  onPageChange,
}: Readonly<{
  findings: MonitoringFindingItem[];
  isLoading: boolean;
  error: unknown;
  isFetching: boolean;
  page: number;
  limit: number;
  total: number;
  onPageChange: (page: number) => void;
}>) {
  let content: React.ReactNode;
  if (error) {
    content = (
      <p role="alert" className="mt-3 text-[13px] text-error">
        {error instanceof Error
          ? error.message
          : "Unable to load monitoring findings."}
      </p>
    );
  } else if (isLoading) {
    content = (
      <p className="mt-3 text-[13px] text-on-surface-muted">
        Loading monitoring findings...
      </p>
    );
  } else if (findings.length === 0) {
    content = (
      <p className="mt-3 text-[13px] text-on-surface-muted">
        No DNS or security configuration changes detected yet.
      </p>
    );
  } else {
    content = (
      <div className="mt-4 space-y-3">
        {findings.map((f) => (
          <div
            key={f.id}
            className="rounded-lg border border-outline-subtle bg-surface-subtle p-3.5 text-[13px]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={getFindingBadgeStatus(f.classification)} />
                <span className="font-mono text-[11px] font-semibold text-on-surface-muted">
                  {f.checkType} · {f.classification} · {f.severity}
                </span>
              </div>
              <span className="text-[12px] text-on-surface-muted">
                {new Date(f.createdAt).toLocaleString()}
              </span>
            </div>
            <p className="mt-1.5 font-semibold text-on-surface">{f.title}</p>
            <p className="mt-0.5 text-on-surface-subtle">{f.description}</p>
            {(f.previousValue || f.newValue) && (
              <p className="mt-1.5 font-mono text-[11px] text-on-surface-muted break-all">
                {f.previousValue ?? "none"} → {f.newValue ?? "none"}
              </p>
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <Card>
      <h2 className="text-[16px] font-semibold text-on-surface">
        Detected Changes &amp; Findings
      </h2>
      {content}
      <Pagination
        page={page}
        limit={limit}
        total={total}
        onPageChange={onPageChange}
        isLoading={isFetching}
      />
    </Card>
  );
}

function DomainHealthTimelineCard({
  scans,
  isLoading,
  onCompareWithPrevious,
}: Readonly<{
  scans: RelatedScanItem[];
  isLoading: boolean;
  onCompareWithPrevious: (baselineScanId: string, targetScanId: string) => void;
}>) {
  const scoredScans = scans.filter((s) => typeof s.scoreTotal === "number");

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[16px] font-semibold text-on-surface">
            Domain Health Timeline
          </h2>
          <p className="mt-0.5 text-[12px] text-on-surface-muted">
            Score and grade changes across recent scans, with one-click
            comparison against the previous scan.
          </p>
        </div>
      </div>

      {isLoading && (
        <p className="mt-3 text-[13px] text-on-surface-muted">
          Loading health timeline...
        </p>
      )}
      {!isLoading && scoredScans.length === 0 && (
        <p className="mt-3 text-[13px] text-on-surface-muted">
          No scored scans recorded yet for this domain.
        </p>
      )}
      {!isLoading && scoredScans.length > 0 && (
        <ol className="mt-4 space-y-2.5">
          {scoredScans.map((scan, index) => {
            const prevScan = scoredScans[index + 1];
            const delta =
              prevScan &&
              scan.scoreTotal !== null &&
              prevScan.scoreTotal !== null
                ? scan.scoreTotal - prevScan.scoreTotal
                : null;

            let deltaBadge: React.ReactNode = null;
            if (delta !== null && delta > 0) {
              deltaBadge = (
                <span className="rounded-full bg-pass-container px-2 py-0.5 font-mono text-[11px] font-semibold text-on-pass-container">
                  +{delta} pts
                </span>
              );
            } else if (delta !== null && delta < 0) {
              deltaBadge = (
                <span className="rounded-full bg-error-container px-2 py-0.5 font-mono text-[11px] font-semibold text-on-error-container">
                  {delta} pts
                </span>
              );
            } else if (delta === 0) {
              deltaBadge = (
                <span className="rounded-full bg-surface-muted px-2 py-0.5 font-mono text-[11px] font-semibold text-on-surface-muted">
                  0 pts
                </span>
              );
            }

            return (
              <li
                key={scan.scanId}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-subtle bg-surface-subtle px-4 py-2.5 text-[13px]"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-mono font-bold text-on-surface">
                    {scan.scoreTotal}/100 ({scan.grade ?? "—"})
                  </span>
                  {deltaBadge}
                  <span className="text-[12px] text-on-surface-muted">
                    {new Date(scan.createdAt).toLocaleString()}
                  </span>
                </div>
                {prevScan && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      onCompareWithPrevious(prevScan.scanId, scan.scanId)
                    }
                  >
                    <GitCompareArrows
                      className="h-3.5 w-3.5"
                      aria-hidden="true"
                    />
                    <span>Compare with previous</span>
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}

function RelatedScansCard({
  scans,
  isLoading,
  error,
  isFetching,
  page,
  limit,
  total,
  onPageChange,
}: Readonly<{
  scans: RelatedScanItem[];
  isLoading: boolean;
  error: unknown;
  isFetching: boolean;
  page: number;
  limit: number;
  total: number;
  onPageChange: (page: number) => void;
}>) {
  let content: React.ReactNode;
  if (error) {
    content = (
      <p role="alert" className="mt-3 text-[13px] text-error">
        {error instanceof Error
          ? error.message
          : "Unable to load related scans."}
      </p>
    );
  } else if (isLoading) {
    content = (
      <p className="mt-3 text-[13px] text-on-surface-muted">
        Loading related scans...
      </p>
    );
  } else if (scans.length === 0) {
    content = (
      <p className="mt-3 text-[13px] text-on-surface-muted">
        No claimed scans found for this domain yet.
      </p>
    );
  } else {
    content = (
      <div className="mt-3 space-y-2">
        {scans.map((scan) => (
          <div
            key={scan.scanId}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-subtle px-4 py-2.5 text-[13px]"
          >
            <div className="flex items-center gap-3">
              <StatusBadge status={getScanBadgeStatus(scan.status)} />
              <span className="font-mono font-semibold text-on-surface">
                {scan.scoreTotal !== null
                  ? `${scan.scoreTotal}/100 (${scan.grade ?? "—"})`
                  : "Unscored"}
              </span>
              <span className="text-[12px] text-on-surface-muted">
                {new Date(scan.createdAt).toLocaleString()}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Link
                href={`/dashboard/scans/${scan.scanId}`}
                className={getButtonClassName("secondary", "sm")}
              >
                View Report
              </Link>
              <Link
                href={`/dashboard/fix-wizard/${scan.scanId}`}
                className={getButtonClassName("secondary", "sm")}
              >
                Fix Wizard
              </Link>
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <Card>
      <h2 className="text-[16px] font-semibold text-on-surface">
        Related Claimed Scans
      </h2>
      {content}
      <Pagination
        page={page}
        limit={limit}
        total={total}
        onPageChange={onPageChange}
        isLoading={isFetching}
      />
    </Card>
  );
}

function ScoreHistoryChart({
  history,
}: Readonly<{ history: MonitoringHistoryItem[] }>) {
  const points = [...history]
    .reverse()
    .filter(
      (item) =>
        item.score !== null ||
        item.deliveryScore !== null ||
        item.securityScore !== null,
    )
    .slice(-14);
  if (points.length < 2) {
    return (
      <p className="mt-3 text-[12px] text-on-surface-muted">
        At least two stored scans are required to draw a score history chart.
      </p>
    );
  }
  const width = 700;
  const height = 220;
  const series = [
    {
      label: "Overall",
      key: "score" as const,
      color: "#6750a4",
    },
    {
      label: "Delivery",
      key: "deliveryScore" as const,
      color: "#2563eb",
    },
    {
      label: "Security",
      key: "securityScore" as const,
      color: "#16a34a",
    },
  ];
  const makePolyline = (key: "score" | "deliveryScore" | "securityScore") => {
    const valid = points
      .map((item, index) => ({ value: item[key], index }))
      .filter((entry) => entry.value !== null);
    return valid
      .map((entry) => {
        const x = (entry.index / (points.length - 1)) * width;
        const y = height - ((entry.value ?? 0) / 100) * height;
        return `${x},${y}`;
      })
      .join(" ");
  };

  return (
    <div className="mt-4">
      <div className="flex flex-wrap gap-4 text-[12px] text-on-surface-muted">
        {series.map((item) => (
          <span key={item.label}>
            <span
              className="mr-1 inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: item.color }}
            />
            {item.label}
          </span>
        ))}
      </div>
      <div className="mt-2 overflow-x-auto">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Overall, delivery and security score history"
          className="min-w-[700px]"
        >
          {[0, 25, 50, 75, 100].map((tick) => (
            <line
              key={tick}
              x1="0"
              x2={width}
              y1={height - (tick / 100) * height}
              y2={height - (tick / 100) * height}
              stroke="currentColor"
              strokeOpacity="0.12"
            />
          ))}
          {series.map((item) => (
            <polyline
              key={item.label}
              points={makePolyline(item.key)}
              fill="none"
              stroke={item.color}
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
        </svg>
      </div>
    </div>
  );
}

function MonitoringHistoryCard({
  history,
  error,
  isLoading,
  isFetching,
  page,
  limit,
  total,
  onPageChange,
}: Readonly<{
  history: MonitoringHistoryItem[];
  error: unknown;
  isLoading: boolean;
  isFetching: boolean;
  page: number;
  limit: number;
  total: number;
  onPageChange: (page: number) => void;
}>) {
  let content: React.ReactNode;
  if (error) {
    content = (
      <p role="alert" className="mt-3 text-[13px] text-error">
        {error instanceof Error
          ? error.message
          : "Unable to load monitoring history."}
      </p>
    );
  } else if (isLoading) {
    content = (
      <p className="mt-3 text-[13px] text-on-surface-muted">
        Loading monitoring history...
      </p>
    );
  } else if (history.length === 0) {
    content = (
      <p className="mt-3 text-[13px] text-on-surface-muted">
        No scheduled monitoring runs recorded yet.
      </p>
    );
  } else {
    content = (
      <div className="mt-4 space-y-3">
        {history.map((item) => (
          <div
            key={item.id}
            className="rounded-lg border border-outline-subtle bg-surface-subtle p-3 text-[13px]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono font-semibold text-on-surface">
                {item.state} · {item.score ?? "—"}/100 ({item.grade})
              </span>
              <span className="text-[12px] text-on-surface-muted">
                {new Date(item.createdAt).toLocaleString()}
              </span>
            </div>
            {item.changes && item.changes.length > 0 && (
              <ul className="mt-2 space-y-1 text-[12px] text-on-surface-subtle">
                {item.changes.map((change, index) => (
                  <li key={`${item.id}-${index}`}>
                    <strong>{change.checkType}</strong> ({change.kind}):{" "}
                    {change.previousStatus ?? "—"} → {change.newStatus}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <Card>
      <h2 className="text-[16px] font-semibold text-on-surface">
        DNS &amp; Security Change History
      </h2>
      <ScoreHistoryChart history={history} />
      {content}
      <Pagination
        page={page}
        limit={limit}
        total={total}
        onPageChange={onPageChange}
        isLoading={isFetching}
      />
    </Card>
  );
}

function getLookalikeBadge(status: LookalikeStatus): string {
  if (status === "DISMISSED" || status === "TAKEN_DOWN" || status === "OWNED")
    return "PASS";
  if (status === "REPORTED") return "FAIL";
  if (status === "REVIEWED") return "INFO";
  return "WARN";
}

function LookalikeWatchCard({
  items,
  canEdit,
  isLoading,
  error,
  isFetching,
  page,
  limit,
  total,
  isUpdating,
  onPageChange,
  onStatusChange,
}: Readonly<{
  items: LookalikeDomainItem[];
  canEdit: boolean;
  isLoading: boolean;
  error: unknown;
  isFetching: boolean;
  page: number;
  limit: number;
  total: number;
  isUpdating: boolean;
  onPageChange: (page: number) => void;
  onStatusChange: (id: string, status: LookalikeStatus) => void;
}>) {
  let content: React.ReactNode;
  if (error) {
    content = (
      <p role="alert" className="mt-3 text-[13px] text-error">
        {error instanceof Error
          ? error.message
          : "Unable to load lookalike domain observations."}
      </p>
    );
  } else if (isLoading) {
    content = (
      <p className="mt-3 text-[13px] text-on-surface-muted">
        Loading lookalike domain observations...
      </p>
    );
  } else if (items.length === 0) {
    content = (
      <p className="mt-3 text-[13px] text-on-surface-muted">
        No active lookalike domains observed across the sampled typo, homoglyph,
        TLD-swap, and brand-keyword variants yet.
      </p>
    );
  } else {
    content = (
      <div className="mt-3 space-y-2.5">
        {items.map((item) => (
          <div
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-outline-subtle bg-surface-subtle px-4 py-3 text-[13px]"
          >
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold text-on-surface">
                  {item.candidateDomain}
                </span>
                <StatusBadge status={getLookalikeBadge(item.status)} />
                <span className="rounded bg-surface-muted px-2 py-0.5 font-mono text-[11px] text-on-surface-muted">
                  {item.kind}
                </span>
              </div>
              <p className="text-[12px] text-on-surface-subtle">
                {item.hasWeb ? "Web DNS active" : "No A record"} ·{" "}
                {item.hasMx ? "MX active (can receive email)" : "No MX"}
                {item.registeredAt
                  ? ` · Registered ${new Date(item.registeredAt).toLocaleDateString()}`
                  : ""}
                {item.registrar ? ` (${item.registrar})` : ""}
              </p>
              <p className="text-[11px] text-on-surface-muted">
                First seen {new Date(item.firstSeenAt).toLocaleString()} · Last
                seen {new Date(item.lastSeenAt).toLocaleString()}
              </p>
            </div>
            {canEdit && <div className="flex items-center gap-2">
              {item.status !== "REVIEWED" && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isUpdating}
                  onClick={() => onStatusChange(item.id, "REVIEWED")}
                >
                  Mark Reviewed
                </Button>
              )}
              {item.status !== "DISMISSED" && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isUpdating}
                  onClick={() => onStatusChange(item.id, "DISMISSED")}
                >
                  Ignore
                </Button>
              )}
              {item.status !== "OWNED" && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isUpdating}
                  onClick={() => onStatusChange(item.id, "OWNED")}
                >
                  This is mine
                </Button>
              )}
            </div>}
          </div>
        ))}
      </div>
    );
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[16px] font-semibold text-on-surface">
          Lookalike Domain Watch ({total})
        </h2>
      </div>
      <p className="mt-1 text-[12px] text-on-surface-muted">
        Checks a bounded deterministic sample of typo, homoglyph, TLD-swap, and
        seller-keyword variants via DNS and RDAP; not an internet-wide registry
        scan.
      </p>
      {content}
      <Pagination
        page={page}
        limit={limit}
        total={total}
        onPageChange={onPageChange}
        isLoading={isFetching}
      />
    </Card>
  );
}

function DmarcImportsList({
  isLoading,
  imports,
}: Readonly<{ isLoading: boolean; imports: DmarcImport[] }>) {
  if (isLoading) {
    return (
      <p className="mt-4 text-[13px] text-on-surface-muted">
        Loading import status...
      </p>
    );
  }
  if (imports.length === 0) {
    return (
      <p className="mt-4 text-[13px] text-on-surface-muted">
        No DMARC reports have been received.
      </p>
    );
  }
  return (
    <div className="mt-4 divide-y divide-outline-subtle">
      {imports.slice(0, 8).map((item) => (
        <div
          key={item.id}
          className="flex flex-wrap items-center justify-between gap-3 py-3"
        >
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium text-on-surface">
              {item.originalName}
            </p>
            <p className="text-[12px] text-on-surface-muted">
              {new Date(item.receivedAt).toLocaleString()}
            </p>
          </div>
          <span className="text-[12px] font-semibold text-on-surface">
            {item.status}
          </span>
        </div>
      ))}
    </div>
  );
}

function DmarcReadinessBody({
  isLoading,
  isError,
  readiness,
}: Readonly<{
  isLoading: boolean;
  isError: boolean;
  readiness: DmarcReadiness | undefined;
}>) {
  if (isLoading) {
    return (
      <p className="mt-3 text-[13px] text-on-surface-muted">
        Calculating readiness...
      </p>
    );
  }
  if (isError) {
    return (
      <p className="mt-3 text-[13px] text-error">
        Could not calculate readiness.
      </p>
    );
  }
  if (!readiness) return null;
  return (
    <div className="mt-4 grid gap-4 md:grid-cols-[1fr_auto] md:items-center">
      <div>
        <p className="text-[13px] font-semibold text-on-surface">
          {readiness.status.replaceAll("_", " ").toLowerCase()}
        </p>
        <p className="mt-1 text-[12px] text-on-surface-muted">
          {readiness.coverageDays} days of data · Current policy: p=
          {readiness.currentPolicy}
        </p>
        {readiness.requirements && (
          <ul className="mt-3 space-y-1 text-[12px]">
            {readiness.requirements.map((req) => (
              <li key={req.key} className="flex gap-2">
                <span aria-hidden className={req.met ? "text-pass" : "text-error"}>
                  {req.met ? "✓" : "✗"}
                </span>
                <span className="text-on-surface-subtle">
                  <span className="sr-only">
                    {req.met ? "Met: " : "Not met: "}
                  </span>
                  {req.label}
                  {req.detail ? ` — ${req.detail}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
        {readiness.fixSendersFirst > 0 && (
          <p className="mt-2 text-[13px] font-semibold text-error">
            Fix {readiness.fixSendersFirst} sender
            {readiness.fixSendersFirst === 1 ? "" : "s"} first
          </p>
        )}
        {readiness.actionableSenders && readiness.actionableSenders.length > 0 && (
          <ul className="mt-2 space-y-1 text-[12px] text-on-surface-subtle">
            {readiness.actionableSenders.map((item) => (
              <li key={item.id}>
                <span className="font-semibold text-on-surface">
                  {item.providerName}:
                </span>{" "}
                {item.reason}
                {item.recommendation && (
                  <span className="block text-on-surface-muted">
                    {item.recommendation}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {readiness.nextSteps && readiness.nextSteps.length > 0 && (
          <div className="mt-3 rounded-lg border border-outline-subtle bg-surface-subtle px-3 py-2 text-[12px] text-on-surface-subtle">
            <p className="font-semibold text-on-surface">
              {readiness.recommendedNextPolicy
                ? `Next policy: p=${readiness.recommendedNextPolicy}`
                : "Next steps"}
            </p>
            <ul className="mt-1 list-disc pl-4">
              {readiness.nextSteps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-[12px] text-on-surface-muted">
        <span>Identified</span>
        <strong className="text-right text-on-surface">
          {readiness.identifiedSenders}
        </strong>
        <span>Passing</span>
        <strong className="text-right text-on-surface">
          {readiness.passingSenders}
        </strong>
        <span>Failing</span>
        <strong className="text-right text-error">
          {readiness.failingSenders}
        </strong>
        <span>Unknown</span>
        <strong className="text-right text-on-surface">
          {readiness.unknownSenders}
        </strong>
      </div>
    </div>
  );
}

function formatSenderStatusLabel(status: DmarcSender["status"]): string {
  if (status === "BLOCKED") return "BLOCKED (spoofing)";
  if (status === "APPROVED") return "APPROVED (mine)";
  return status;
}

function DmarcSendersList({
  isLoading,
  senders,
  canEdit,
  isPending,
  onDecision,
}: Readonly<{
  isLoading: boolean;
  senders: DmarcSender[];
  canEdit: boolean;
  isPending: boolean;
  onDecision: (senderId: string, status: DmarcSender["status"]) => void;
}>) {
  if (isLoading) {
    return (
      <p className="mt-3 text-[13px] text-on-surface-muted">
        Loading senders...
      </p>
    );
  }
  if (senders.length === 0) {
    return (
      <p className="mt-3 text-[13px] text-on-surface-muted">
        No senders have been identified from processed reports.
      </p>
    );
  }
  return (
    <div className="mt-4 divide-y divide-outline-subtle">
      {senders.map((sender) => (
        <div key={sender.id} className="py-4 first:pt-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-[14px] font-semibold text-on-surface">
                {sender.providerName}
              </p>
              <p className="mt-1 text-[12px] text-on-surface-muted">
                {sender.sourceIps.join(", ")}
              </p>
            </div>
            <span
              className={`text-[12px] font-semibold ${sender.status === "BLOCKED" ? "text-error" : "text-on-surface"}`}
            >
              {formatSenderStatusLabel(sender.status)}
            </span>
          </div>
          {sender.reverseDns.length > 0 && (
            <p className="mt-1 break-all text-[12px] text-on-surface-muted">
              Reverse DNS: {sender.reverseDns.join(", ")}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2 text-[12px] text-on-surface-muted">
            <span>{sender.messageCount} messages</span>
            <span>{sender.passingMessages} passing</span>
            <span>{sender.failingMessages} failing</span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-on-surface-muted">
            <span>
              SPF: {sender.spfPassCount} pass · {sender.spfAlignedCount} aligned
            </span>
            <span>
              DKIM: {sender.dkimPassCount} pass · {sender.dkimAlignedCount} aligned
            </span>
            <span>
              Receiver: {sender.receiverDecisions.NONE} delivered ·{" "}
              {sender.receiverDecisions.QUARANTINE} quarantined ·{" "}
              {sender.receiverDecisions.REJECT} rejected
            </span>
          </div>
          <p className="mt-2 text-[12px] text-on-surface-subtle">
            {sender.recommendation}
          </p>
          {canEdit && (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={isPending || sender.status === "APPROVED"}
                onClick={() => onDecision(sender.id, "APPROVED")}
              >
                This is mine
              </Button>
              <Button
                size="sm"
                variant="danger"
                disabled={isPending || sender.status === "BLOCKED"}
                onClick={() => onDecision(sender.id, "BLOCKED")}
              >
                Not mine (spoofing)
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={isPending || sender.status === "IGNORED"}
                onClick={() => onDecision(sender.id, "IGNORED")}
              >
                Ignore
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={isPending || sender.status === "UNREVIEWED"}
                onClick={() => onDecision(sender.id, "UNREVIEWED")}
              >
                Reset
              </Button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function DmarcSetupHelperCard({
  isLoading,
  isError,
  error,
  setup,
  copied,
  onCopy,
}: Readonly<{
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  setup: DmarcSetup | undefined;
  copied: string | null;
  onCopy: (value: string) => void;
}>) {
  if (isLoading) {
    return (
      <Card>
        <p className="text-[13px] text-on-surface-muted">
          Loading DMARC setup record...
        </p>
      </Card>
    );
  }
  if (isError) {
    const isForbidden = error instanceof ApiError && error.statusCode === 403;
    return (
      <Card>
        <p className="text-[13px] text-on-surface-subtle">
          {isForbidden
            ? "The DMARC setup helper is available to workspace members who can edit domains. Ask an owner, admin or member to set it up."
            : "Could not generate the DMARC setup record."}
        </p>
      </Card>
    );
  }
  if (!setup) return null;
  return (
    <Card>
      <h2 className="text-[17px] font-semibold text-on-surface">
        DMARC setup helper
      </h2>
      <p className="mt-2 text-[13px] text-on-surface-subtle">
        {setup.instructions}
      </p>
      <div className="mt-4 space-y-3">
        <div>
          <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
            Record type
          </p>
          <p className="mt-1 text-[13px] text-on-surface">{setup.recordType}</p>
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
            Host / name
          </p>
          <code className="mt-1 block break-all rounded-lg border border-outline bg-surface-subtle px-3 py-2 font-mono text-[12px] text-on-surface">
            {setup.host}
          </code>
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
            Current record
          </p>
          <code className="mt-1 block break-all rounded-lg border border-outline bg-surface-subtle px-3 py-2 font-mono text-[12px] text-on-surface">
            {setup.currentRecord ?? "No DMARC record found"}
          </code>
        </div>
        {setup.warning && (
          <p
            role="alert"
            className="rounded-lg border border-warn/30 bg-warn-container px-3 py-2 text-[12px] text-on-warn-container"
          >
            {setup.warning}
          </p>
        )}
        {setup.newRecord && (
          <div>
            <div className="flex items-center justify-between gap-3">
              <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
                New record
              </p>
              <button
                type="button"
                disabled={setup.copyAllowed === false}
                title={
                  setup.copyAllowed === false
                    ? "Fix the validation errors before copying"
                    : undefined
                }
                onClick={() => onCopy(setup.newRecord!)}
                className="text-on-surface-muted hover:text-on-surface disabled:cursor-not-allowed disabled:opacity-40"
                aria-label="Copy updated DMARC record"
              >
                {copied === "setup" ? (
                  <Check className="h-4 w-4 text-pass" />
                ) : (
                  <Copy className="h-4 w-4" />
                )}
              </button>
            </div>
            <code className="mt-1 block break-all rounded-lg border border-outline bg-surface-subtle px-3 py-3 font-mono text-[12px] text-on-surface">
              {setup.newRecord}
            </code>
            {setup.validation?.valid && (
              <p className="mt-2 text-[12px] text-pass">
                Record validated — safe to publish.
              </p>
            )}
            {setup.validation && setup.validation.errors.length > 0 && (
              <ul role="alert" className="mt-2 list-disc pl-4 text-[12px] text-error">
                {setup.validation.errors.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            )}
            {setup.validation && setup.validation.warnings.length > 0 && (
              <ul className="mt-2 list-disc pl-4 text-[12px] text-on-warn-container">
                {setup.validation.warnings.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            )}
            {setup.externalReportAuthorization?.required &&
              setup.externalReportAuthorization.verified !== true && (
                <p className="mt-2 text-[12px] text-on-surface-muted">
                  Some mailbox providers only send reports to an outside address
                  once the report-authorization record exists on our side.{" "}
                  {setup.externalReportAuthorization.verified === false
                    ? "It was not found yet; reports may be delayed until Sendora publishes it."
                    : "We could not check it right now."}
                </p>
              )}
          </div>
        )}
      </div>
    </Card>
  );
}

function DmarcReportsPanel({
  domainId,
  canEdit,
}: Readonly<{ domainId: string; canEdit: boolean }>) {
  const queryClient = useQueryClient();
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const addressQuery = useQuery({
    queryKey: ["dmarc-address", domainId],
    queryFn: () =>
      apiRequest<DmarcReportingAddress>(
        `/domains/${domainId}/dmarc/reporting-address`,
      ),
  });
  const importsQuery = useQuery({
    queryKey: ["dmarc-imports", domainId],
    queryFn: () =>
      apiRequest<DmarcImport[]>(`/domains/${domainId}/dmarc/imports`),
    refetchInterval: (query) =>
      query.state.data?.some((item) =>
        ["RECEIVED", "QUEUED", "PROCESSING"].includes(item.status),
      )
        ? 3000
        : false,
  });
  const sendersQuery = useQuery({
    queryKey: ["dmarc-senders", domainId],
    queryFn: () =>
      apiRequest<DmarcSender[]>(`/domains/${domainId}/dmarc/senders`),
  });
  const readinessQuery = useQuery({
    queryKey: ["dmarc-readiness", domainId],
    queryFn: () =>
      apiRequest<DmarcReadiness>(`/domains/${domainId}/dmarc/readiness`),
  });
  const setupQuery = useQuery({
    queryKey: ["dmarc-setup", domainId],
    queryFn: () =>
      apiRequest<DmarcSetup>(`/domains/${domainId}/dmarc/setup`),
  });

  const uploadMutation = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.set("file", file);
      return apiRequest<{ importId: string; status: string; duplicate: boolean }>(
        `/domains/${domainId}/dmarc/reports/upload`,
        { method: "POST", body: form },
      );
    },
    onSuccess: () => {
      setUploadError(null);
      void queryClient.invalidateQueries({ queryKey: ["dmarc-imports", domainId] });
      void queryClient.invalidateQueries({ queryKey: ["dmarc-senders", domainId] });
      void queryClient.invalidateQueries({ queryKey: ["dmarc-readiness", domainId] }); void queryClient.invalidateQueries({ queryKey: ["dmarc-analytics", domainId] });
    },
    onError: (error) =>
      setUploadError(error instanceof Error ? error.message : "Upload failed."),
  });

  const decisionMutation = useMutation({
    mutationFn: ({
      senderId,
      status,
    }: {
      senderId: string;
      status: DmarcSender["status"];
    }) =>
      apiRequest<{ senderId: string; status: string }>(
        `/domains/${domainId}/dmarc/senders/${senderId}/status`,
        { method: "PATCH", body: { status } },
      ),
    onSuccess: () => {
      setDecisionError(null);
      void queryClient.invalidateQueries({ queryKey: ["dmarc-senders", domainId] });
      void queryClient.invalidateQueries({ queryKey: ["dmarc-readiness", domainId] }); void queryClient.invalidateQueries({ queryKey: ["dmarc-analytics", domainId] });
    },
    onError: (error) => {
      setDecisionError(
        error instanceof Error ? error.message : "Unable to update sender decision.",
      );
    },
  });

  const copyValue = async (key: string, value: string) => {
    setCopyError(null);
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.setTimeout(() => setCopied(null), 1500);
    } catch {
      setCopyError("Unable to copy to clipboard. Copy the value manually.");
    }
  };

  const imports = importsQuery.data ?? [];
  const senders = sendersQuery.data ?? [];
  const readiness = readinessQuery.data;
  const setup = setupQuery.data;

  return (
    <div className="space-y-6">
      {addressQuery.isLoading && (
        <Card><p className="text-[13px] text-on-surface-muted">Loading reporting address...</p></Card>
      )}
      {addressQuery.isError && (
        <Card><p className="text-[13px] text-error">Could not load the reporting address.</p></Card>
      )}
      {addressQuery.data && (
        <Card>
          <h2 className="text-[17px] font-semibold text-on-surface">Aggregate reporting address</h2>
          <p className="mt-2 text-[13px] text-on-surface-subtle">{addressQuery.data.instructions}</p>
          {addressQuery.data.reportingAddress ? (
            <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-outline bg-surface-subtle px-3 py-3">
              <code className="break-all font-mono text-[13px] text-on-surface">{addressQuery.data.reportingAddress}</code>
              <button type="button" onClick={() => void copyValue("address", addressQuery.data!.reportingAddress!)} className="shrink-0 text-on-surface-muted hover:text-on-surface" aria-label="Copy reporting address">
                {copied === "address" ? <Check className="h-4 w-4 text-pass" /> : <Copy className="h-4 w-4" />}
              </button>
            </div>
          ) : (
            <p className="mt-3 rounded-lg border border-outline-subtle bg-surface-subtle px-3 py-2 text-[12px] text-on-surface-muted">
              Manual report upload is active below. Automatic inbound email receiving is not configured.
            </p>
          )}
          {copyError && <p role="alert" className="mt-2 text-[12px] text-error">{copyError}</p>}
        </Card>
      )}

      <Card>
        <h2 className="text-[17px] font-semibold text-on-surface">Import aggregate reports</h2>
        <p className="mt-2 text-[13px] text-on-surface-subtle">Upload XML, GZIP, ZIP or saved EML reports. Files are processed in the background.</p>
        {canEdit ? (
          <label className="mt-4 flex min-h-14 cursor-pointer items-center justify-between gap-3 rounded-lg border border-dashed border-outline px-4 py-3 hover:border-primary">
            <span className="text-[13px] text-on-surface">Choose a DMARC report</span>
            <input
              type="file"
              accept=".xml,.gz,.zip,.eml,application/xml,application/gzip,application/zip,message/rfc822"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) uploadMutation.mutate(file);
                event.target.value = "";
              }}
            />
          </label>
        ) : (
          <p className="mt-4 text-[12px] text-on-surface-muted">
            Workspace viewers can review imported reports but cannot upload or
            change sender decisions.
          </p>
        )}
        {uploadMutation.isPending && <p className="mt-3 text-[13px] text-on-surface-muted">Uploading and queuing report...</p>}
        {uploadError && <p role="alert" className="mt-3 text-[13px] text-error">{uploadError}</p>}
        <DmarcImportsList
          isLoading={importsQuery.isLoading}
          imports={imports}
        />
      </Card>

      <Card>
        <h2 className="text-[17px] font-semibold text-on-surface">Ready to enforce</h2>
        <DmarcReadinessBody
          isLoading={readinessQuery.isLoading}
          isError={readinessQuery.isError}
          readiness={readiness}
        />
      </Card>

      <DmarcAnalyticsCard domainId={domainId} />

      <Card>
        <h2 className="text-[17px] font-semibold text-on-surface">Sender overview</h2>
        {decisionError && (
          <p role="alert" className="mt-2 text-[12px] text-error">{decisionError}</p>
        )}
        <DmarcSendersList
          isLoading={sendersQuery.isLoading}
          senders={senders}
          canEdit={canEdit}
          isPending={decisionMutation.isPending}
          onDecision={(senderId, status) =>
            decisionMutation.mutate({ senderId, status })
          }
        />
      </Card>

      <DmarcSetupHelperCard
        isLoading={setupQuery.isLoading}
        isError={setupQuery.isError}
        error={setupQuery.error}
        setup={setup}
        copied={copied}
        onCopy={(value) => void copyValue("setup", value)}
      />
    </div>
  );
}

type DomainDetailTab = "overview" | "dmarc" | "history" | "alerts";

function DomainDetailContent({
  userId,
  domainId,
}: Readonly<{ userId: string; domainId: string }>) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { canEdit } = useActiveWorkspace();
  const [activeTab, setActiveTab] = useState<DomainDetailTab>("overview");
  const [comparePair, setComparePair] = useState<{
    baselineScanId: string;
    targetScanId: string;
  } | null>(null);
  const [challenge, setChallenge] = useState<ChallengeResponse | null>(null);
  const [verifyMsg, setVerifyMsg] = useState<VerifyResponse | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [dnsProvider, setDnsProvider] = useState("");
  const [mailProvider, setMailProvider] = useState("");
  const [historyPage, setHistoryPage] = useState(1);
  const [findingsPage, setFindingsPage] = useState(1);
  const [lookalikesPage, setLookalikesPage] = useState(1);
  const [scansPage, setScansPage] = useState(1);
  const [alertsPage, setAlertsPage] = useState(1);
  const [preflightResult, setPreflightResult] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [monitorNotice, setMonitorNotice] = useState<MonitorNotice | null>(
    null,
  );
  const [monitorSchedule, setMonitorSchedule] = useState<ScheduleDraft>(
    defaultScheduleDraft,
  );

  useEffect(() => {
    if (!monitorNotice) return;
    const timer = setTimeout(() => setMonitorNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [monitorNotice]);

  useEffect(() => {
    if (!actionMsg) return;
    const timer = setTimeout(() => setActionMsg(null), 4000);
    return () => clearTimeout(timer);
  }, [actionMsg]);

  const domainQuery = useQuery({
    queryKey: ["domain", userId, domainId],
    queryFn: () => apiRequest<DomainDetail>(`/domains/${domainId}`),
  });

  const scanNowMutation = useCreateUserScanMutation(userId);

  const domainAlertsQuery = useQuery({
    queryKey: ["domain-alerts", userId, domainId, alertsPage],
    queryFn: () =>
      apiRequest<PaginatedResponse<DomainAlertItem>>(
        `/notifications/alerts?domainId=${domainId}&page=${alertsPage}&limit=20`,
      ),
  });

  useEffect(() => {
    if (domainQuery.data) {
      setDnsProvider(domainQuery.data.dnsProvider ?? "");
      setMailProvider(domainQuery.data.mailProvider ?? "");
    }
  }, [domainQuery.data]);

  const relatedScansQuery = useQuery({
    queryKey: [
      "domain-related-scans",
      userId,
      domainQuery.data?.name,
      scansPage,
    ],
    enabled: Boolean(domainQuery.data?.name),
    queryFn: () =>
      apiRequest<PaginatedResponse<RelatedScanItem>>(
        `/scans?domain=${encodeURIComponent(
          domainQuery.data?.name ?? "",
        )}&page=${scansPage}&limit=10`,
      ),
  });

  // A manual or first check runs in the worker, so the result is not ready
  // when the request returns. Poll until the monitor reports a new scan.
  const [pendingCheck, setPendingCheck] = useState<{
    since: number;
    previousScannedAt: string | null;
  } | null>(null);

  const monitoringQuery = useQuery({
    queryKey: ["monitoring", userId, domainId],
    queryFn: () =>
      apiRequest<MonitoringStatus>(`/domains/${domainId}/monitoring`),
    refetchInterval: pendingCheck ? 3000 : LIST_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });

  useEffect(() => {
    if (!pendingCheck) return;
    const lastScannedAt = monitoringQuery.data?.lastScannedAt ?? null;
    if (lastScannedAt && lastScannedAt !== pendingCheck.previousScannedAt) {
      setPendingCheck(null);
      for (const key of [
        "monitoring-history",
        "monitoring-findings",
        "monitoring-lookalikes",
        "domain",
        "domain-alerts",
      ]) {
        void queryClient.invalidateQueries({
          queryKey: [key, userId, domainId],
        });
      }
      const score = monitoringQuery.data?.currentScore;
      setMonitorNotice({
        kind: "success",
        text:
          score !== null && score !== undefined
            ? `Check finished. Latest score: ${score}/100 (${monitoringQuery.data?.currentGrade ?? "—"}).`
            : "Check finished, but the scan did not produce a score. See history for details.",
      });
    } else if (Date.now() - pendingCheck.since > 180_000) {
      setPendingCheck(null);
      setMonitorNotice({
        kind: "error",
        text: "The check is taking longer than expected. Make sure the worker is running, then refresh in a minute.",
      });
    }
    // dataUpdatedAt changes on every poll, so the timeout is also evaluated.
  }, [
    pendingCheck,
    monitoringQuery.data,
    monitoringQuery.dataUpdatedAt,
    queryClient,
    userId,
    domainId,
  ]);

  useEffect(() => {
    if (monitoringQuery.data?.monitoringDomainId) {
      setMonitorSchedule(scheduleDraftFromStatus(monitoringQuery.data));
    }
  }, [monitoringQuery.data]);

  const verificationQuery = useQuery({
    queryKey: ["domain-verification", userId, domainId],
    queryFn: () => fetchDomainVerificationStatus(domainId),
    // After a challenge is issued, poll until verified / expired / failed.
    refetchInterval: (query) =>
      verificationRefetchInterval(
        Boolean(challenge) || Boolean(query.state.data?.hasActiveChallenge),
        query.state.data?.verificationStatus,
      ),
    ...LIVE_QUERY_OPTIONS,
  });

  const polledVerificationStatus = verificationQuery.data?.verificationStatus;
  useEffect(() => {
    if (polledVerificationStatus === "VERIFIED") {
      void queryClient.invalidateQueries({
        queryKey: ["domain", userId, domainId],
      });
    }
  }, [polledVerificationStatus, queryClient, userId, domainId]);

  const historyQuery = useQuery({
    queryKey: ["monitoring-history", userId, domainId, historyPage],
    queryFn: () =>
      apiRequest<PaginatedResponse<MonitoringHistoryItem>>(
        `/domains/${domainId}/monitoring/history?page=${historyPage}&limit=20`,
      ),
    refetchInterval: LIST_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });

  const findingsQuery = useQuery({
    queryKey: ["monitoring-findings", userId, domainId, findingsPage],
    queryFn: () => fetchMonitoringFindings(domainId, findingsPage, 10),
    refetchInterval: LIST_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });

  const lookalikesQuery = useQuery({
    queryKey: ["monitoring-lookalikes", userId, domainId, lookalikesPage],
    queryFn: () => fetchDomainLookalikes(domainId, lookalikesPage, 10),
    refetchInterval: LIST_POLL_MS,
    ...LIVE_QUERY_OPTIONS,
  });

  const lookalikeStatusMutation = useMutation({
    mutationFn: ({
      lookalikeId,
      status,
    }: {
      lookalikeId: string;
      status: LookalikeStatus;
    }) => updateLookalikeStatus(domainId, lookalikeId, status),
    onMutate: () => {
      setActionErr(null);
      setActionMsg(null);
    },
    onSuccess: (res) => {
      setActionMsg(`Marked ${res.candidateDomain} as ${res.status}.`);
      void queryClient.invalidateQueries({
        queryKey: ["monitoring-lookalikes", userId, domainId],
      });
    },
    onError: (err: unknown) => {
      setActionMsg(null);
      setActionErr(
        err instanceof Error
          ? err.message
          : "Unable to update lookalike status.",
      );
    },
  });

  const issueChallenge = useMutation({
    mutationFn: () => {
      if (challenge || verificationQuery.data?.hasActiveChallenge) {
        return regenerateDomainVerificationChallenge(domainId);
      }
      return apiRequest<ChallengeResponse>(
        `/domains/${domainId}/verify/challenge`,
        { method: "POST" },
      );
    },
    onMutate: () => {
      setActionErr(null);
      setActionMsg(null);
    },
    onSuccess: (res) => {
      setActionErr(null);
      setChallenge(res);
      void queryClient.invalidateQueries({
        queryKey: ["domain-verification", userId, domainId],
      });
    },
    onError: (err: unknown) => {
      setActionMsg(null);
      setActionErr(
        err instanceof Error ? err.message : "Failed to issue challenge.",
      );
    },
  });

  const verifyNow = useMutation({
    mutationFn: () =>
      apiRequest<VerifyResponse>(`/domains/${domainId}/verify`, {
        method: "POST",
      }),
    onMutate: () => {
      setActionErr(null);
      setActionMsg(null);
    },
    onSuccess: (res) => {
      setActionErr(null);
      setVerifyMsg(res);
      if (res.verified) {
        void queryClient.invalidateQueries({
          queryKey: ["domain", userId, domainId],
        });
        void queryClient.invalidateQueries({
          queryKey: ["domain-verification", userId, domainId],
        });
      }
    },
    onError: (err: unknown) => {
      setActionMsg(null);
      setActionErr(err instanceof Error ? err.message : "Verification failed.");
    },
  });

  const monitorAction = useMutation({
    mutationFn: ({
      action,
      schedule,
    }: {
      action: MonitorAction;
      schedule?: ScheduleDraft;
    }) => {
      if (action === "disable") {
        return apiRequest(`/domains/${domainId}/monitoring`, {
          method: "DELETE",
        });
      }
      if (action === "updateSchedule") {
        return apiRequest(`/domains/${domainId}/monitoring`, {
          method: "PATCH",
          body: schedule ? toSchedulePayload(schedule) : {},
        });
      }
      if (action === "runNow") {
        return apiRequest(`/domains/${domainId}/monitoring/run-now`, {
          method: "POST",
        });
      }
      return apiRequest(`/domains/${domainId}/monitoring/${action}`, {
        method: "POST",
        ...(action === "enable" && schedule
          ? { body: toSchedulePayload(schedule) }
          : {}),
      });
    },
    onMutate: () => {
      setActionErr(null);
      setActionMsg(null);
      setMonitorNotice(null);
    },
    onSuccess: (data, variables) => {
      setActionErr(null);
      const next = (data as { nextScanAt?: string | null } | undefined)
        ?.nextScanAt;
      const nextText = next ? ` Next check: ${formatNextScan(next)}.` : "";
      const messages: Record<MonitorAction, string> = {
        enable: "Monitoring enabled.",
        resume: "Monitoring resumed.",
        pause: "Monitoring paused.",
        disable:
          "Monitoring disabled. Your history and schedule are saved and will be restored when you enable it again.",
        updateSchedule: variables.schedule
          ? `Schedule updated: ${describeSchedule(variables.schedule)}.`
          : "Schedule updated.",
        runNow:
          "Check started. This page updates automatically when it finishes.",
      };
      // Shown inside the monitoring card, next to the buttons, so the result
      // is visible without scrolling to the top of the page.
      setMonitorNotice({
        kind: "success",
        text: `${messages[variables.action]}${
          variables.action === "disable" || variables.action === "runNow"
            ? ""
            : nextText
        }`,
      });
      const firstScanQueued =
        variables.action === "enable" &&
        !(data as { baselineScanId?: string | null } | undefined)
          ?.baselineScanId;
      if (variables.action === "runNow" || firstScanQueued) {
        setPendingCheck({
          since: Date.now(),
          previousScannedAt: monitoringQuery.data?.lastScannedAt ?? null,
        });
      }
      void queryClient.invalidateQueries({
        queryKey: ["monitoring", userId, domainId],
      });
      void queryClient.invalidateQueries({
        queryKey: ["monitoring-history", userId, domainId],
      });
    },
    onError: (err: unknown) => {
      setActionMsg(null);
      setMonitorNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Monitoring action failed.",
      });
    },
  });

  const updateMetaMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/domains/${domainId}`, {
        method: "PATCH",
        body: {
          dnsProvider: dnsProvider.trim() || undefined,
          mailProvider: mailProvider.trim() || undefined,
        },
      }),
    onMutate: () => {
      setActionErr(null);
      setActionMsg(null);
    },
    onSuccess: () => {
      setActionErr(null);
      setActionMsg("Domain provider metadata updated.");
      void queryClient.invalidateQueries({
        queryKey: ["domain", userId, domainId],
      });
    },
    onError: (err: unknown) => {
      setActionMsg(null);
      setActionErr(
        err instanceof Error ? err.message : "Failed to update domain.",
      );
    },
  });

  const preflightMutation = useMutation({
    mutationFn: () =>
      apiRequest<Record<string, unknown>>(
        `/domains/${domainId}/monitoring/preflight`,
        { method: "POST" },
      ),
    onMutate: () => {
      setActionErr(null);
      setActionMsg(null);
    },
    onSuccess: (res) => {
      setActionErr(null);
      setPreflightResult(res);
    },
    onError: (err: unknown) => {
      setActionMsg(null);
      setActionErr(
        err instanceof Error ? err.message : "Preflight check failed.",
      );
    },
  });

  const dom = domainQuery.data;
  const history = historyQuery.data?.items ?? [];

  const detailTabs = [
    ["overview", "Overview"],
    ["dmarc", "DMARC Reports"],
    ["history", "History"],
    ["alerts", "Alerts"],
  ] as const;

  const handleDetailTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    let nextIndex: number;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % detailTabs.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + detailTabs.length) % detailTabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = detailTabs.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    const [nextKey] = detailTabs[nextIndex];
    setActiveTab(nextKey);
    document.getElementById(`domain-tab-${nextKey}`)?.focus();
  };

  if (domainQuery.error && !dom) {
    return (
      <div className="space-y-4">
        <Link
          href="/dashboard/domains"
          className="text-[13px] font-medium text-primary hover:underline"
        >
          ← Back to Managed Domains
        </Link>
        <h1 className="text-[22px] font-bold text-on-surface">
          Domain Unavailable
        </h1>
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
        >
          {domainQuery.error instanceof Error
            ? domainQuery.error.message
            : "Unable to load domain details."}{" "}
          If this domain belongs to another workspace, switch workspace and try
          again.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            href="/dashboard/domains"
            className="text-[13px] font-medium text-primary hover:underline"
          >
            ← Back to Managed Domains
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <h1 className="min-w-0 break-all font-mono text-[26px] font-bold text-on-surface">
              {dom?.name ??
                (domainQuery.error ? "Domain Unavailable" : "Loading...")}
            </h1>
            {dom && <StatusBadge status={dom.isVerified ? "VERIFIED" : "UNVERIFIED"} />}
          </div>
        </div>
        {dom && canEdit && (
          <Button
            size="sm"
            onClick={() =>
              scanNowMutation.mutate(dom.name, {
                onSuccess: (scan) => router.push(`/scans/${scan.scanId}`),
                onError: (error) =>
                  setActionErr(
                    error instanceof Error
                      ? error.message
                      : "Unable to start scan.",
                  ),
              })
            }
            disabled={scanNowMutation.isPending}
          >
            {scanNowMutation.isPending ? "Starting..." : "Scan Now"}
          </Button>
        )}
      </div>

      {domainQuery.error && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
        >
          {domainQuery.error instanceof Error
            ? domainQuery.error.message
            : "Unable to load domain details."}
        </div>
      )}

      {actionErr && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
        >
          {actionErr}
        </div>
      )}
      {actionMsg && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-pass/30 bg-pass-container p-3 text-[13px] text-on-pass-container"
        >
          {actionMsg}
        </div>
      )}

      <div
        role="tablist"
        aria-label="Domain detail sections"
        className="flex flex-wrap gap-2 border-b border-outline-subtle pb-2"
      >
        {detailTabs.map(([key, label], index) => (
          <button
            key={key}
            id={`domain-tab-${key}`}
            role="tab"
            type="button"
            aria-selected={activeTab === key}
            aria-controls={`domain-panel-${key}`}
            tabIndex={activeTab === key ? 0 : -1}
            onClick={() => setActiveTab(key)}
            onKeyDown={(e) => handleDetailTabKeyDown(e, index)}
            className={`rounded-lg px-3.5 py-2 text-[13px] font-semibold cursor-pointer ${
              activeTab === key
                ? "bg-primary-container text-on-primary-container"
                : "text-on-surface-subtle hover:bg-surface-muted"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === "overview" && (
        <div
          id="domain-panel-overview"
          role="tabpanel"
          aria-labelledby="domain-tab-overview"
          className="space-y-6"
        >
          <Card>
            <h2 className="text-[16px] font-semibold text-on-surface">
              Domain Provider Metadata
            </h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                updateMetaMutation.mutate();
              }}
              className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end"
            >
              <label className="flex flex-col gap-1.5 text-[12px] font-semibold text-on-surface-subtle">
                <span>DNS Provider</span>
                <input
                  id="domain-detail-dns-provider"
                  type="text"
                  value={dnsProvider}
                  onChange={(e) => setDnsProvider(e.target.value)}
                  readOnly={!canEdit}
                  placeholder="DNS Provider (e.g. Cloudflare)"
                  className="rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] font-normal text-on-surface"
                />
              </label>
              <label className="flex flex-col gap-1.5 text-[12px] font-semibold text-on-surface-subtle">
                <span>Mail Provider</span>
                <input
                  id="domain-detail-mail-provider"
                  type="text"
                  value={mailProvider}
                  onChange={(e) => setMailProvider(e.target.value)}
                  readOnly={!canEdit}
                  placeholder="Mail Provider (e.g. Google Workspace)"
                  className="rounded-lg border border-outline bg-surface px-3 py-2 text-[13px] font-normal text-on-surface"
                />
              </label>
              {canEdit && (
                <Button type="submit" disabled={updateMetaMutation.isPending}>
                  {updateMetaMutation.isPending ? "Saving..." : "Save Metadata"}
                </Button>
              )}
            </form>
          </Card>

          <VerificationCard
            dom={dom}
            ver={verificationQuery.data}
            challenge={challenge}
            verifyMsg={verifyMsg}
            isIssuing={issueChallenge.isPending}
            isVerifying={verifyNow.isPending}
            onIssueChallenge={() => issueChallenge.mutate()}
            onVerifyNow={() => verifyNow.mutate()}
            canEdit={canEdit}
          />

          <FindingsCard
            findings={findingsQuery.data?.items ?? []}
            isLoading={findingsQuery.isLoading}
            error={findingsQuery.error}
            isFetching={findingsQuery.isFetching}
            page={findingsPage}
            limit={findingsQuery.data?.limit ?? 10}
            total={findingsQuery.data?.total ?? 0}
            onPageChange={setFindingsPage}
          />

          <MonitoringControlCard
            isVerified={Boolean(dom?.isVerified)}
            canEdit={canEdit}
            mon={monitoringQuery.data}
            isLoading={monitoringQuery.isLoading}
            error={monitoringQuery.error}
            isMonitorPending={monitorAction.isPending || pendingCheck !== null}
            isPreflightPending={preflightMutation.isPending}
            preflightResult={preflightResult}
            schedule={monitorSchedule}
            notice={monitorNotice}
            checkInProgress={pendingCheck !== null}
            onScheduleChange={setMonitorSchedule}
            onPreflight={() => preflightMutation.mutate()}
            onMonitorAction={(action) =>
              monitorAction.mutate({ action, schedule: monitorSchedule })
            }
          />
        </div>
      )}

      {activeTab === "history" && (
        <div
          id="domain-panel-history"
          role="tabpanel"
          aria-labelledby="domain-tab-history"
          className="space-y-6"
        >
          <LookalikeWatchCard
            items={lookalikesQuery.data?.items ?? []}
            canEdit={canEdit}
            isLoading={lookalikesQuery.isLoading}
            error={lookalikesQuery.error}
            isFetching={lookalikesQuery.isFetching}
            page={lookalikesPage}
            limit={lookalikesQuery.data?.limit ?? 10}
            total={lookalikesQuery.data?.total ?? 0}
            isUpdating={lookalikeStatusMutation.isPending}
            onPageChange={setLookalikesPage}
            onStatusChange={(lookalikeId, status) =>
              lookalikeStatusMutation.mutate({ lookalikeId, status })
            }
          />

          <MonitoringHistoryCard
            history={history}
            error={historyQuery.error}
            isLoading={historyQuery.isLoading}
            isFetching={historyQuery.isFetching}
            page={historyPage}
            limit={historyQuery.data?.limit ?? 20}
            total={historyQuery.data?.total ?? 0}
            onPageChange={setHistoryPage}
          />

          <DomainHealthTimelineCard
            scans={relatedScansQuery.data?.items ?? []}
            isLoading={relatedScansQuery.isLoading}
            onCompareWithPrevious={(baselineScanId, targetScanId) =>
              setComparePair({ baselineScanId, targetScanId })
            }
          />

          <RelatedScansCard
            scans={relatedScansQuery.data?.items ?? []}
            isLoading={relatedScansQuery.isLoading}
            error={relatedScansQuery.error}
            isFetching={relatedScansQuery.isFetching}
            page={scansPage}
            limit={relatedScansQuery.data?.limit ?? 10}
            total={relatedScansQuery.data?.total ?? 0}
            onPageChange={setScansPage}
          />
        </div>
      )}

      {activeTab === "dmarc" && (
        <div
          id="domain-panel-dmarc"
          role="tabpanel"
          aria-labelledby="domain-tab-dmarc"
          className="space-y-6"
        >
          <DmarcReportsPanel domainId={domainId} canEdit={canEdit} />
        </div>
      )}

      <AgencyToolsSection domainId={domainId} />

      {activeTab === "alerts" && (
        <div
          id="domain-panel-alerts"
          role="tabpanel"
          aria-labelledby="domain-tab-alerts"
          className="space-y-3"
        >
          {(() => {
            if (domainAlertsQuery.isLoading) {
              return (
                <Card>
                  <p className="text-[13px] text-on-surface-muted">
                    Loading domain alerts...
                  </p>
                </Card>
              );
            }
            const alertItems = domainAlertsQuery.data?.items ?? [];
            if (alertItems.length === 0) {
              return (
                <Card>
                  <p className="text-[13px] text-on-surface-muted">
                    No alerts are associated with this domain.
                  </p>
                </Card>
              );
            }
            return alertItems.map((alert) => (
              <Card key={alert.id}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <StatusBadge
                      status={
                        alert.severity === "HIGH" ||
                        alert.severity === "CRITICAL"
                          ? "FAIL"
                          : "WARN"
                      }
                    />
                    <h3 className="mt-2 text-[15px] font-semibold text-on-surface">
                      {alert.title}
                    </h3>
                    <p className="mt-1 text-[13px] text-on-surface-subtle">
                      {alert.body}
                    </p>
                    <p className="mt-2 text-[11px] text-on-surface-muted">
                      {alert.type} · {alert.lifecycleStatus} ·{" "}
                      {new Date(alert.createdAt).toLocaleString()}
                    </p>
                  </div>
                  {alert.relatedScanId && (
                    <Link
                      href={`/dashboard/scans/${alert.relatedScanId}`}
                      className={getButtonClassName("secondary", "sm")}
                    >
                      View Scan
                    </Link>
                  )}
                </div>
              </Card>
            ));
          })()}
          <Pagination
            page={alertsPage}
            limit={20}
            total={domainAlertsQuery.data?.total ?? 0}
            onPageChange={setAlertsPage}
            isLoading={domainAlertsQuery.isFetching}
          />
        </div>
      )}

      <ScanComparisonDrawer
        open={Boolean(comparePair)}
        baselineScanId={comparePair?.baselineScanId ?? null}
        targetScanId={comparePair?.targetScanId ?? null}
        onSwap={() =>
          setComparePair((prev) =>
            prev
              ? {
                  baselineScanId: prev.targetScanId,
                  targetScanId: prev.baselineScanId,
                }
              : null,
          )
        }
        onClose={() => setComparePair(null)}
      />
    </div>
  );
}

export default function DomainDetailPage() {
  const params = useParams<{ domainId: string }>();
  const domainId = params?.domainId ?? "";

  const user = useCurrentUser();
  return (
    <DomainDetailContent userId={user.id} domainId={domainId} />
  );
}
