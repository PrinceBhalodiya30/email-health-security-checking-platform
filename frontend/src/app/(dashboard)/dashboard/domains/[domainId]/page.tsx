'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  Lock,
  Pause,
  Play,
  ShieldCheck,
} from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { DashboardShell } from '@/components/layout/dashboard-shell';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Pagination, PaginatedResponse } from '@/components/ui/pagination';
import {
  DomainVerificationStatusResponse,
  MonitoringFindingItem,
  fetchDomainVerificationStatus,
  fetchMonitoringFindings,
  regenerateDomainVerificationChallenge,
} from '@/features/protection/api/protection.api';
import { apiRequest } from '@/lib/api/client';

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

function getFindingBadgeStatus(
  classification: MonitoringFindingItem['classification'],
): string {
  if (classification === 'SECURITY_DEGRADATION') return 'FAIL';
  if (classification === 'SECURITY_IMPROVEMENT') return 'PASS';
  return 'WARN';
}

function getScanBadgeStatus(status: string): string {
  if (status === 'COMPLETE') return 'PASS';
  if (status === 'PARTIAL') return 'WARN';
  return 'FAIL';
}

function getChallengeButtonLabel(
  isPending: boolean,
  hasChallenge: boolean,
): string {
  if (isPending) return 'Generating...';
  return hasChallenge ? 'Regenerate TXT Challenge' : 'Generate TXT Challenge';
}

function ChallengeInstructionsBox({
  challenge,
  copiedKey,
  onCopy,
  isVerifying,
  onVerifyNow,
}: Readonly<{
  challenge: ChallengeResponse;
  copiedKey: string | null;
  onCopy: (key: string, val: string) => void;
  isVerifying: boolean;
  onVerifyNow: () => void;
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
            onClick={() => onCopy('name', challenge.txtName)}
            className="text-on-surface-muted hover:text-on-surface cursor-pointer"
          >
            {copiedKey === 'name' ? (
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
            onClick={() => onCopy('val', challenge.txtValue)}
            className="text-on-surface-muted hover:text-on-surface cursor-pointer"
          >
            {copiedKey === 'val' ? (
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
        <Button size="sm" onClick={onVerifyNow} disabled={isVerifying}>
          {isVerifying ? 'Checking DNS...' : 'Verify DNS Now'}
        </Button>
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
}: Readonly<{
  dom: DomainDetail | undefined;
  ver: DomainVerificationStatusResponse | undefined;
  challenge: ChallengeResponse | null;
  verifyMsg: VerifyResponse | null;
  isIssuing: boolean;
  isVerifying: boolean;
  onIssueChallenge: () => void;
  onVerifyNow: () => void;
}>) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyValue = (key: string, val: string) => {
    void navigator.clipboard.writeText(val);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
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
        {!dom?.isVerified && (
          <Button size="sm" onClick={onIssueChallenge} disabled={isIssuing}>
            {getChallengeButtonLabel(
              isIssuing,
              Boolean(challenge || ver?.hasActiveChallenge),
            )}
          </Button>
        )}
      </div>

      {dom?.isVerified ? (
        <div className="mt-4 space-y-2">
          <div className="flex items-center gap-2 rounded-lg border border-pass/30 bg-pass-container p-3.5 text-[13px] text-on-pass-container">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Ownership verified via live DNS TXT lookup
              {dom.verifiedAt
                ? ` on ${new Date(dom.verifiedAt).toLocaleString()}`
                : ''}
              . Monitoring and DMARC analytics are unlocked.
            </span>
          </div>
          {ver && (
            <p className="text-[12px] text-on-surface-muted">
              Status:{' '}
              <span className="font-mono font-semibold text-on-surface">
                {ver.verificationStatus}
              </span>
              {ver.lastCheckedAt
                ? ` · Last checked ${new Date(ver.lastCheckedAt).toLocaleString()}`
                : ''}
              {ver.failureCount > 0
                ? ` · Consecutive lookup misses: ${ver.failureCount}`
                : ''}
              {ver.graceUntil
                ? ` · Grace until ${new Date(ver.graceUntil).toLocaleString()}`
                : ''}
            </p>
          )}
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <p className="text-[13px] text-on-surface-subtle">
            Signing in proves inbox access only. Publish a DNS TXT record on your
            domain to prove control before enabling continuous monitoring or
            DMARC ingestion.
          </p>
          {ver && (
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-on-surface-muted">
              <span>Verification status:</span>
              <span className="font-mono font-semibold text-on-surface">
                {ver.verificationStatus}
              </span>
              {ver.hasActiveChallenge && ver.challengeExpiresAt && (
                <span>
                  · Active challenge expires{' '}
                  {new Date(ver.challengeExpiresAt).toLocaleString()}
                </span>
              )}
            </div>
          )}

          {challenge && (
            <ChallengeInstructionsBox
              challenge={challenge}
              copiedKey={copiedKey}
              onCopy={copyValue}
              isVerifying={isVerifying}
              onVerifyNow={onVerifyNow}
            />
          )}

          {!challenge && ver?.hasActiveChallenge && (
            <div className="space-y-3 rounded-xl border border-outline-subtle bg-surface-subtle p-4">
              <div>
                <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
                  Active TXT Record Name (Host)
                </p>
                <div className="mt-1 flex items-center justify-between gap-2 rounded border border-outline bg-surface px-3 py-2 font-mono text-[12px]">
                  <span>{ver.txtName}</span>
                  <button
                    type="button"
                    onClick={() => copyValue('name', ver.txtName)}
                    className="text-on-surface-muted hover:text-on-surface cursor-pointer"
                  >
                    {copiedKey === 'name' ? (
                      <Check className="h-3.5 w-3.5 text-pass" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>
              <p className="text-[12px] text-on-surface-subtle">
                An active verification challenge is already waiting. If you
                already published the TXT record in DNS, click{' '}
                <strong>Verify DNS Now</strong>. If you need to see a new token
                value, click <strong>Regenerate TXT Challenge</strong> above.
              </p>
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <span className="text-[12px] text-on-surface-muted">
                  {ver.challengeExpiresAt
                    ? `Expires: ${new Date(ver.challengeExpiresAt).toLocaleString()}`
                    : ''}
                </span>
                <Button
                  size="sm"
                  onClick={onVerifyNow}
                  disabled={isVerifying}
                >
                  {isVerifying ? 'Checking DNS...' : 'Verify DNS Now'}
                </Button>
              </div>
            </div>
          )}

          {verifyMsg && (
            <div
              className={`rounded-lg border p-3 text-[13px] ${
                verifyMsg.verified
                  ? 'border-pass/30 bg-pass-container text-on-pass-container'
                  : 'border-warn/30 bg-warn-container text-on-warn-container'
              }`}
            >
              <strong>{verifyMsg.status}:</strong> {verifyMsg.message}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function MonitoringControlCard({
  isVerified,
  mon,
  isMonitorPending,
  isPreflightPending,
  preflightResult,
  onPreflight,
  onMonitorAction,
}: Readonly<{
  isVerified: boolean;
  mon: MonitoringStatus | undefined;
  isMonitorPending: boolean;
  isPreflightPending: boolean;
  preflightResult: Record<string, unknown> | null;
  onPreflight: () => void;
  onMonitorAction: (action: 'enable' | 'pause' | 'resume' | 'disable') => void;
}>) {
  let actionControls: React.ReactNode;
  if (!isVerified) {
    actionControls = (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-surface-muted px-3 py-1 text-[12px] font-semibold text-on-surface-muted">
        <Lock className="h-3.5 w-3.5" /> Verify Domain First
      </span>
    );
  } else if (!mon?.enabled) {
    actionControls = (
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          onClick={onPreflight}
          disabled={isPreflightPending}
        >
          {isPreflightPending ? 'Checking...' : 'Run Preflight Check'}
        </Button>
        <Button
          size="sm"
          onClick={() => onMonitorAction('enable')}
          disabled={isMonitorPending}
        >
          <Play className="h-3.5 w-3.5" />
          <span>Enable Monitoring</span>
        </Button>
      </div>
    );
  } else {
    actionControls = (
      <div className="flex gap-2">
        {mon.active ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => onMonitorAction('pause')}
            disabled={isMonitorPending}
          >
            <Pause className="h-3.5 w-3.5" />
            <span>Pause</span>
          </Button>
        ) : (
          <Button
            size="sm"
            onClick={() => onMonitorAction('resume')}
            disabled={isMonitorPending}
          >
            <Play className="h-3.5 w-3.5" />
            <span>Resume</span>
          </Button>
        )}
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            if (
              window.confirm(
                'Disable continuous monitoring for this domain? Existing scan history will be preserved.',
              )
            ) {
              onMonitorAction('disable');
            }
          }}
          disabled={isMonitorPending}
        >
          Disable
        </Button>
      </div>
    );
  }

  const resolvedStatus =
    mon?.status ?? (mon?.active ? (mon.lastState ?? 'ACTIVE') : 'PAUSED');

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Activity className="h-5 w-5 text-primary" aria-hidden="true" />
          <h2 className="text-[17px] font-semibold text-on-surface">
            Continuous Domain Monitoring
          </h2>
        </div>
        {actionControls}
      </div>

      {preflightResult && (
        <pre className="mt-4 overflow-x-auto rounded-lg border border-outline-subtle bg-surface-subtle p-3 font-mono text-[12px] text-on-surface">
          {JSON.stringify(preflightResult, null, 2)}
        </pre>
      )}

      {mon?.enabled && (
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-4">
          <div className="rounded-lg bg-surface-subtle p-3">
            <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
              Protection Status
            </p>
            <p className="mt-1 font-mono text-[14px] font-bold text-on-surface">
              {resolvedStatus}
            </p>
            <p className="mt-0.5 text-[11px] text-on-surface-muted">
              Every {mon.intervalHours ?? 24}h
              {mon.consecutiveFailures
                ? ` · ${mon.consecutiveFailures} failures`
                : ''}
            </p>
          </div>
          <div className="rounded-lg bg-surface-subtle p-3">
            <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
              Latest Score
            </p>
            <p className="mt-1 font-mono text-[14px] font-bold text-on-surface">
              {mon.currentScore !== null && mon.currentScore !== undefined
                ? `${mon.currentScore}/100 (${mon.currentGrade ?? '—'})`
                : 'Pending first run'}
            </p>
          </div>
          <div className="rounded-lg bg-surface-subtle p-3">
            <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
              Last Checked
            </p>
            <p className="mt-1 text-[13px] text-on-surface">
              {mon.lastScannedAt
                ? new Date(mon.lastScannedAt).toLocaleString()
                : '—'}
            </p>
          </div>
          <div className="rounded-lg bg-surface-subtle p-3">
            <p className="text-[11px] font-semibold uppercase text-on-surface-muted">
              Next Scheduled
            </p>
            <p className="mt-1 text-[13px] text-on-surface">
              {mon.nextScanAt
                ? new Date(mon.nextScanAt).toLocaleString()
                : '—'}
            </p>
          </div>
        </div>
      )}
    </Card>
  );
}

function FindingsCard({
  findings,
  isLoading,
  isFetching,
  page,
  limit,
  total,
  onPageChange,
}: Readonly<{
  findings: MonitoringFindingItem[];
  isLoading: boolean;
  isFetching: boolean;
  page: number;
  limit: number;
  total: number;
  onPageChange: (page: number) => void;
}>) {
  let content: React.ReactNode;
  if (isLoading) {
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
                {f.previousValue ?? 'none'} → {f.newValue ?? 'none'}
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

function RelatedScansCard({
  scans,
  isFetching,
  page,
  limit,
  total,
  onPageChange,
}: Readonly<{
  scans: RelatedScanItem[];
  isFetching: boolean;
  page: number;
  limit: number;
  total: number;
  onPageChange: (page: number) => void;
}>) {
  return (
    <Card>
      <h2 className="text-[16px] font-semibold text-on-surface">
        Related Claimed Scans
      </h2>
      {scans.length === 0 ? (
        <p className="mt-3 text-[13px] text-on-surface-muted">
          No claimed scans found for this domain yet.
        </p>
      ) : (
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
                    ? `${scan.scoreTotal}/100 (${scan.grade ?? '—'})`
                    : 'Unscored'}
                </span>
                <span className="text-[12px] text-on-surface-muted">
                  {new Date(scan.createdAt).toLocaleString()}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Link href={`/dashboard/scans/${scan.scanId}`}>
                  <Button size="sm" variant="secondary">
                    View Report
                  </Button>
                </Link>
                <Link href={`/dashboard/fix-wizard/${scan.scanId}`}>
                  <Button size="sm" variant="secondary">
                    Fix Wizard
                  </Button>
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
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

function DomainDetailContent({
  activeOrgId,
  domainId,
}: Readonly<{ activeOrgId: string; domainId: string }>) {
  const queryClient = useQueryClient();
  const [challenge, setChallenge] = useState<ChallengeResponse | null>(null);
  const [verifyMsg, setVerifyMsg] = useState<VerifyResponse | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [dnsProvider, setDnsProvider] = useState('');
  const [mailProvider, setMailProvider] = useState('');
  const [historyPage, setHistoryPage] = useState(1);
  const [findingsPage, setFindingsPage] = useState(1);
  const [scansPage, setScansPage] = useState(1);
  const [preflightResult, setPreflightResult] = useState<Record<
    string,
    unknown
  > | null>(null);

  const domainQuery = useQuery({
    queryKey: ['domain', activeOrgId, domainId],
    queryFn: () =>
      apiRequest<DomainDetail>(
        `/organisations/${activeOrgId}/domains/${domainId}`,
      ),
  });

  useEffect(() => {
    if (domainQuery.data) {
      setDnsProvider(domainQuery.data.dnsProvider ?? '');
      setMailProvider(domainQuery.data.mailProvider ?? '');
    }
  }, [domainQuery.data]);

  const relatedScansQuery = useQuery({
    queryKey: [
      'domain-related-scans',
      activeOrgId,
      domainQuery.data?.name,
      scansPage,
    ],
    enabled: Boolean(domainQuery.data?.name),
    queryFn: () =>
      apiRequest<PaginatedResponse<RelatedScanItem>>(
        `/scans?organisationId=${activeOrgId}&domain=${encodeURIComponent(
          domainQuery.data?.name ?? '',
        )}&page=${scansPage}&limit=10`,
      ),
  });

  const monitoringQuery = useQuery({
    queryKey: ['monitoring', activeOrgId, domainId],
    queryFn: () =>
      apiRequest<MonitoringStatus>(
        `/organisations/${activeOrgId}/domains/${domainId}/monitoring`,
      ),
  });

  const verificationQuery = useQuery({
    queryKey: ['domain-verification', activeOrgId, domainId],
    queryFn: () => fetchDomainVerificationStatus(activeOrgId, domainId),
  });

  const historyQuery = useQuery({
    queryKey: ['monitoring-history', activeOrgId, domainId, historyPage],
    queryFn: () =>
      apiRequest<PaginatedResponse<MonitoringHistoryItem>>(
        `/organisations/${activeOrgId}/domains/${domainId}/monitoring/history?page=${historyPage}&limit=20`,
      ),
  });

  const findingsQuery = useQuery({
    queryKey: ['monitoring-findings', activeOrgId, domainId, findingsPage],
    queryFn: () =>
      fetchMonitoringFindings(activeOrgId, domainId, findingsPage, 10),
  });

  const issueChallenge = useMutation({
    mutationFn: () => {
      if (challenge || verificationQuery.data?.hasActiveChallenge) {
        return regenerateDomainVerificationChallenge(activeOrgId, domainId);
      }
      return apiRequest<ChallengeResponse>(
        `/organisations/${activeOrgId}/domains/${domainId}/verify/challenge`,
        { method: 'POST' },
      );
    },
    onSuccess: (res) => {
      setActionErr(null);
      setChallenge(res);
      void queryClient.invalidateQueries({
        queryKey: ['domain-verification', activeOrgId, domainId],
      });
    },
    onError: (err: unknown) => {
      setActionErr(
        err instanceof Error ? err.message : 'Failed to issue challenge.',
      );
    },
  });

  const verifyNow = useMutation({
    mutationFn: () =>
      apiRequest<VerifyResponse>(
        `/organisations/${activeOrgId}/domains/${domainId}/verify`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      setActionErr(null);
      setVerifyMsg(res);
      if (res.verified) {
        void queryClient.invalidateQueries({
          queryKey: ['domain', activeOrgId, domainId],
        });
        void queryClient.invalidateQueries({
          queryKey: ['domain-verification', activeOrgId, domainId],
        });
      }
    },
    onError: (err: unknown) => {
      setActionErr(
        err instanceof Error ? err.message : 'Verification failed.',
      );
    },
  });

  const monitorAction = useMutation({
    mutationFn: (action: 'enable' | 'pause' | 'resume' | 'disable') => {
      if (action === 'disable') {
        return apiRequest(
          `/organisations/${activeOrgId}/domains/${domainId}/monitoring`,
          { method: 'DELETE' },
        );
      }
      return apiRequest(
        `/organisations/${activeOrgId}/domains/${domainId}/monitoring/${action}`,
        { method: 'POST' },
      );
    },
    onSuccess: () => {
      setActionErr(null);
      void queryClient.invalidateQueries({
        queryKey: ['monitoring', activeOrgId, domainId],
      });
      void queryClient.invalidateQueries({
        queryKey: ['monitoring-history', activeOrgId, domainId],
      });
    },
    onError: (err: unknown) => {
      setActionErr(
        err instanceof Error ? err.message : 'Monitoring action failed.',
      );
    },
  });

  const updateMetaMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/organisations/${activeOrgId}/domains/${domainId}`, {
        method: 'PATCH',
        body: {
          dnsProvider: dnsProvider.trim() || undefined,
          mailProvider: mailProvider.trim() || undefined,
        },
      }),
    onSuccess: () => {
      setActionErr(null);
      setActionMsg('Domain provider metadata updated.');
      void queryClient.invalidateQueries({
        queryKey: ['domain', activeOrgId, domainId],
      });
    },
    onError: (err: unknown) => {
      setActionMsg(null);
      setActionErr(
        err instanceof Error ? err.message : 'Failed to update domain.',
      );
    },
  });

  const preflightMutation = useMutation({
    mutationFn: () =>
      apiRequest<Record<string, unknown>>(
        `/organisations/${activeOrgId}/domains/${domainId}/monitoring/preflight`,
        { method: 'POST' },
      ),
    onSuccess: (res) => {
      setActionErr(null);
      setPreflightResult(res);
    },
    onError: (err: unknown) => {
      setActionErr(
        err instanceof Error ? err.message : 'Preflight check failed.',
      );
    },
  });

  const dom = domainQuery.data;
  const history = historyQuery.data?.items ?? [];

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
          <div className="mt-1 flex items-center gap-3">
            <h1 className="font-mono text-[26px] font-bold text-on-surface">
              {dom?.name ?? 'Loading...'}
            </h1>
            {dom && <StatusBadge status={dom.isVerified ? 'PASS' : 'WARN'} />}
          </div>
        </div>
      </div>

      {actionErr && (
        <div className="rounded-lg border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container">
          {actionErr}
        </div>
      )}
      {actionMsg && (
        <div className="rounded-lg border border-pass/30 bg-pass-container p-3 text-[13px] text-on-pass-container">
          {actionMsg}
        </div>
      )}

      <Card>
        <h2 className="text-[16px] font-semibold text-on-surface">
          Domain Provider Metadata
        </h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            updateMetaMutation.mutate();
          }}
          className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3"
        >
          <input
            type="text"
            value={dnsProvider}
            onChange={(e) => setDnsProvider(e.target.value)}
            placeholder="DNS Provider (e.g. Cloudflare)"
            className="rounded-lg border border-outline bg-surface px-3 py-2 text-[13px]"
          />
          <input
            type="text"
            value={mailProvider}
            onChange={(e) => setMailProvider(e.target.value)}
            placeholder="Mail Provider (e.g. Google Workspace)"
            className="rounded-lg border border-outline bg-surface px-3 py-2 text-[13px]"
          />
          <Button type="submit" disabled={updateMetaMutation.isPending}>
            {updateMetaMutation.isPending ? 'Saving...' : 'Save Metadata'}
          </Button>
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
      />

      <MonitoringControlCard
        isVerified={Boolean(dom?.isVerified)}
        mon={monitoringQuery.data}
        isMonitorPending={monitorAction.isPending}
        isPreflightPending={preflightMutation.isPending}
        preflightResult={preflightResult}
        onPreflight={() => preflightMutation.mutate()}
        onMonitorAction={(action) => monitorAction.mutate(action)}
      />

      <FindingsCard
        findings={findingsQuery.data?.items ?? []}
        isLoading={findingsQuery.isLoading}
        isFetching={findingsQuery.isFetching}
        page={findingsPage}
        limit={findingsQuery.data?.limit ?? 10}
        total={findingsQuery.data?.total ?? 0}
        onPageChange={setFindingsPage}
      />

      <Card>
        <h2 className="text-[16px] font-semibold text-on-surface">
          DNS &amp; Security Change History
        </h2>
        {history.length === 0 ? (
          <p className="mt-3 text-[13px] text-on-surface-muted">
            No scheduled monitoring runs recorded yet.
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            {history.map((item) => (
              <div
                key={item.id}
                className="rounded-lg border border-outline-subtle bg-surface-subtle p-3 text-[13px]"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-on-surface">
                    {item.state} · {item.score ?? '—'}/100 ({item.grade})
                  </span>
                  <span className="text-[12px] text-on-surface-muted">
                    {new Date(item.createdAt).toLocaleString()}
                  </span>
                </div>
                {item.changes && item.changes.length > 0 && (
                  <ul className="mt-2 space-y-1 text-[12px] text-on-surface-subtle">
                    {item.changes.map((c, idx) => (
                      <li key={`${item.id}-${idx}`}>
                        <strong>{c.checkType}</strong> ({c.kind}):{' '}
                        {c.previousStatus ?? '—'} → {c.newStatus}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
        <Pagination
          page={historyPage}
          limit={historyQuery.data?.limit ?? 20}
          total={historyQuery.data?.total ?? 0}
          onPageChange={setHistoryPage}
          isLoading={historyQuery.isFetching}
        />
      </Card>

      <RelatedScansCard
        scans={relatedScansQuery.data?.items ?? []}
        isFetching={relatedScansQuery.isFetching}
        page={scansPage}
        limit={relatedScansQuery.data?.limit ?? 10}
        total={relatedScansQuery.data?.total ?? 0}
        onPageChange={setScansPage}
      />
    </div>
  );
}

export default function DomainDetailPage() {
  const params = useParams<{ domainId: string }>();
  const domainId = params?.domainId ?? '';

  return (
    <DashboardShell>
      {({ activeOrgId }) => (
        <DomainDetailContent activeOrgId={activeOrgId} domainId={domainId} />
      )}
    </DashboardShell>
  );
}
