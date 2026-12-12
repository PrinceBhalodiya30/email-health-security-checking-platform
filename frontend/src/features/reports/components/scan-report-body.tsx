'use client';

import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  FileText,
  Globe,
  HelpCircle,
  Info,
  Printer,
  RefreshCw,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { ReactNode, useEffect, useState } from 'react';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { apiRequest } from '@/lib/api/client';
import { DownloadButton } from '@/features/reports/components/download-button';
import { CHECK_METADATA_BY_TYPE } from '@/lib/constants/checks';
import {
  buildPlainEnglishSummary,
  describeDnsProvider,
  getDnsHostInstructions,
  getDnsHostInstructionsForProvider,
  getSpoofRiskExample,
  getSuggestedDnsRecord,
  mapCheckEvidence,
  SELECTABLE_DNS_PROVIDERS,
  sortRecommendationsBySeverity,
} from '@/features/reports/utils/check-evidence-mapper';
import {
  CustomDkimSelectorResult,
  DetectedPlatformAssessment,
  DomainBasicsSummary,
  PublicScanCheck,
  PublicScanReportResponse,
  RecheckCheckResult,
  ScanRecheckHistoryItem,
  SenderRuleChecklistItem,
} from '@/types/public-scan';

const EXTRA_PROTECTION_CHECK_TYPES = new Set(['CAA', 'DNSSEC', 'MTA_STS', 'TLS_RPT']);

const MAIN_FIX_CHECK_TYPES = new Set([
  'TLS_CERTIFICATE',
  'SPF',
  'DKIM',
  'DMARC',
  'MX',
  'DOMAIN_EXPIRY',
  'BLOCKLISTS',
  'FORGOTTEN_SERVICES',
]);

const DKIM_UNASSESSED_MESSAGE =
  "We couldn't check DKIM automatically. Each email system uses its own name for its signature, and we didn't find a common one.";
const DKIM_UNASSESSED_DETAIL =
  'Your email system or host can tell you the name. A test email will be able to check it for you.';
const LOOKALIKE_NEXT_STEP =
  "We can't tell who owns these domains. If you don't own them, ask your registrar or a professional what to do. Similar domains are common and not always a threat.";
const CUSTOM_DKIM_STATUSES = new Set<string>([
  'VALID',
  'INVALID_KEY',
  'REVOKED',
  'NOT_FOUND',
  'DNS_ERROR',
]);

function isCustomDkimStatus(status: string): status is CustomDkimSelectorResult['status'] {
  return CUSTOM_DKIM_STATUSES.has(status);
}

type CheckFilterTab = 'attention' | 'passed' | 'all';

interface ReportFixItem {
  affectedCheck: string;
  title: string;
  severity: string;
  reason: string;
  suggestedAction: string;
  limitationsOrPrerequisites: string;
}

function gradeBadgeClasses(grade: string | null): string {
  switch (grade) {
    case 'A':
      return 'bg-pass-container text-on-pass-container';
    case 'B':
    case 'C':
      return 'bg-warn-container text-on-warn-container';
    case 'D':
    case 'E':
    case 'F':
      return 'bg-error-container text-on-error-container';
    default:
      return 'bg-surface-muted text-on-surface-muted';
  }
}

function formatCheckScore(
  score: number | null,
  maxScore: number | null,
  status?: string,
  includedInScore?: boolean | null,
): string {
  if (
    includedInScore === false ||
    status?.toUpperCase() === 'INFO' ||
    (maxScore === 0 && score === null)
  ) {
    return 'Not scored';
  }
  if (score !== null && maxScore !== null) return `${score}/${maxScore}`;
  if (maxScore !== null) return `—/${maxScore}`;
  return '—';
}

function getCheckScoreColorClass(status?: string): string {
  if (status === 'FAIL' || status === 'ERROR') return 'text-error';
  if (status === 'SKIPPED' || status === 'NOT_ASSESSED') {
    return 'text-on-surface-muted';
  }
  return 'text-on-surface';
}

function getEvidenceHighlightClass(highlight?: 'error' | 'warn'): string {
  if (highlight === 'error') return 'font-bold text-error';
  if (highlight === 'warn') return 'font-semibold text-on-warn-container';
  return 'text-on-surface';
}

async function copyTextSafely(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CopyTextButton({
  text,
  label = 'Copy',
  buttonText = 'Copy',
  compact = false,
}: Readonly<{
  text: string;
  label?: string;
  buttonText?: string;
  compact?: boolean;
}>) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const handleCopy = async () => {
    setCopyError(null);
    const ok = await copyTextSafely(text);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } else {
      setCopyError('Copy failed. Select and copy manually.');
    }
  };

  if (compact) {
    return (
      <div className="inline-flex flex-col items-end gap-1 print:hidden">
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label={label}
          title={copied ? 'Copied' : label}
          className="relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-on-surface-muted transition-colors after:absolute after:-inset-1.5 hover:bg-surface-muted hover:text-on-surface"
        >
          {copied ? (
            <Check className="h-4 w-4 text-pass" aria-hidden="true" />
          ) : (
            <Copy className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
        {copyError && (
          <span role="alert" className="text-[11px] text-error">
            {copyError}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="inline-flex flex-col items-end gap-1 print:hidden">
      <button
        type="button"
        onClick={() => void handleCopy()}
        aria-label={label}
        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-outline bg-surface px-2.5 py-1 text-[11px] font-semibold text-on-surface transition-colors hover:bg-surface-muted"
      >
        {copied ? (
          <Check className="h-3.5 w-3.5 text-pass" aria-hidden="true" />
        ) : (
          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        <span>{copied ? 'Copied' : buttonText}</span>
      </button>
      {copyError && (
        <span role="alert" className="text-[11px] text-error">
          {copyError}
        </span>
      )}
    </div>
  );
}

function AccordionChevron({
  open,
  openLabel = 'Hide',
  closedLabel = 'Show',
}: Readonly<{ open: boolean; openLabel?: string; closedLabel?: string }>) {
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-semibold text-on-surface-muted print:hidden">
      <span>{open ? openLabel : closedLabel}</span>
      {open ? (
        <ChevronUp className="h-4 w-4" aria-hidden="true" />
      ) : (
        <ChevronDown className="h-4 w-4" aria-hidden="true" />
      )}
    </span>
  );
}

function severityLabel(severity: string): string {
  switch (severity.toUpperCase()) {
    case 'CRITICAL':
      return 'Critical';
    case 'HIGH':
      return 'High';
    case 'MEDIUM':
      return 'Medium';
    default:
      return 'Low';
  }
}

function RecommendationSeverityBadge({ severity }: Readonly<{ severity: string }>) {
  const normalized = severity.toUpperCase();
  const label = severityLabel(normalized);

  let container = 'bg-surface-muted text-on-surface-muted';
  if (normalized === 'CRITICAL' || normalized === 'HIGH') {
    container = 'bg-error-container text-on-error-container';
  } else if (normalized === 'MEDIUM') {
    container = 'bg-warn-container text-on-warn-container';
  }

  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.3px] whitespace-nowrap ${container}`}
    >
      {label}
    </span>
  );
}

function CheckEvidenceList({
  evidenceRows,
  observedValue,
}: Readonly<{
  evidenceRows: ReturnType<typeof mapCheckEvidence>;
  observedValue: string | null;
}>) {
  const hasRows = Boolean(evidenceRows && evidenceRows.length > 0);
  if (!observedValue && !hasRows) return null;

  return (
    <div className="space-y-2">
      {observedValue && !hasRows && (
        <p className="overflow-x-auto rounded-lg bg-surface p-3 font-mono text-[12px] text-on-surface">
          {observedValue}
        </p>
      )}
      {evidenceRows && evidenceRows.length > 0 && (
        <dl className="divide-y divide-outline-subtle overflow-hidden rounded-lg border border-outline-subtle bg-surface">
          {evidenceRows.map((row, idx) => (
            <div
              key={`${row.label}-${idx}`}
              className="flex flex-col gap-1 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
            >
              <dt className="shrink-0 text-[13px] text-on-surface-muted sm:w-48">{row.label}</dt>
              <dd className="flex min-w-0 flex-1 items-center justify-end gap-2">
                <span
                  className={`min-w-0 flex-1 break-words text-[13px] sm:text-right ${getEvidenceHighlightClass(
                    row.highlight,
                  )} ${row.monospace ? 'overflow-x-auto font-mono text-[12px]' : ''}`}
                >
                  {row.value}
                </span>
                {row.copyValue && (
                  <CopyTextButton text={row.copyValue} label={`Copy ${row.label}`} compact />
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function CheckRow({
  check,
  expanded,
  onToggle,
}: Readonly<{
  check: PublicScanCheck;
  expanded: boolean;
  onToggle: () => void;
}>) {
  const [activeTab, setActiveTab] = useState<'summary' | 'raw'>('summary');
  const scoreDisplay = formatCheckScore(
    check.score,
    check.maxScore,
    check.status,
    check.includedInScore,
  );
  const meta = CHECK_METADATA_BY_TYPE[check.checkType];
  const isDkimUnassessed =
    check.checkType === 'DKIM' && (check.status === 'SKIPPED' || check.status === 'NOT_ASSESSED');
  const isLookalikeInfo = check.checkType === 'LOOKALIKE_DOMAINS' && check.status === 'INFO';

  const summaryText = isDkimUnassessed
    ? DKIM_UNASSESSED_MESSAGE
    : (check.summary ?? 'No summary available.');

  const evidenceRows = mapCheckEvidence(check.checkType, check.evidenceSummary);
  const hasRawEvidence = Boolean(
    check.evidenceSummary && Object.keys(check.evidenceSummary).length > 0,
  );

  const limitationFromEvidence =
    typeof check.evidenceSummary?.limitation === 'string' &&
    check.evidenceSummary.limitation.trim().length > 0
      ? check.evidenceSummary.limitation.trim()
      : null;

  const unconfirmedNotes = [
    check.errorReason,
    limitationFromEvidence,
    isDkimUnassessed ? DKIM_UNASSESSED_DETAIL : null,
  ].filter((v, idx, arr): v is string => Boolean(v) && arr.indexOf(v) === idx);

  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full cursor-pointer items-center justify-between gap-4 px-6 py-4 text-left transition-colors hover:bg-surface-subtle"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center gap-2.5">
            <span className="text-[15px] font-semibold text-on-surface">
              {meta?.label ?? check.checkType}
            </span>
            <StatusBadge status={check.status} />
          </div>
          <p className="line-clamp-2 break-words text-[13px] text-on-surface-muted">
            {summaryText}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <span
            className={`font-mono text-[12px] font-medium tabular-nums ${getCheckScoreColorClass(
              check.status,
            )}`}
          >
            {scoreDisplay}
          </span>
          <AccordionChevron open={expanded} />
        </div>
      </button>

      <div
        className={
          expanded
            ? 'flex flex-col gap-4 border-t border-outline-subtle bg-surface-subtle px-6 pb-5 pt-3'
            : 'hidden flex-col gap-4 border-t border-outline-subtle bg-surface-subtle px-6 pb-5 pt-3 print:flex'
        }
      >
        {hasRawEvidence && (
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center print:hidden">
            {meta?.description ? (
              <p className="text-[13px] text-on-surface-subtle">{meta.description}</p>
            ) : (
              <span />
            )}
            <div
              role="tablist"
              aria-label="Check detail view"
              className="inline-flex shrink-0 self-start rounded-full border border-outline-subtle bg-surface-muted p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'summary'}
                onClick={() => setActiveTab('summary')}
                className={`cursor-pointer rounded-full px-3 py-1 text-[11px] font-semibold transition-colors ${
                  activeTab === 'summary'
                    ? 'bg-surface text-on-surface shadow-sm'
                    : 'text-on-surface-muted hover:text-on-surface'
                }`}
              >
                Summary
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'raw'}
                onClick={() => setActiveTab('raw')}
                className={`cursor-pointer rounded-full px-3 py-1 text-[11px] font-semibold transition-colors ${
                  activeTab === 'raw'
                    ? 'bg-surface text-on-surface shadow-sm'
                    : 'text-on-surface-muted hover:text-on-surface'
                }`}
              >
                Raw
              </button>
            </div>
          </div>
        )}

        {!hasRawEvidence && meta?.description && (
          <p className="text-[13px] text-on-surface-subtle">{meta.description}</p>
        )}

        {activeTab === 'raw' && hasRawEvidence ? (
          <pre className="max-h-72 overflow-x-auto rounded-lg border border-outline-subtle bg-surface p-3.5 font-mono text-[12px] text-on-surface print:hidden">
            {JSON.stringify(check.evidenceSummary, null, 2)}
          </pre>
        ) : (
          <div className="flex flex-col gap-3">
            {isLookalikeInfo && (
              <p className="border-l-2 border-outline pl-3 text-[13px] text-on-surface-subtle">
                {LOOKALIKE_NEXT_STEP}
              </p>
            )}

            <CheckEvidenceList evidenceRows={evidenceRows} observedValue={check.observedValue} />

            {check.scoreReason && (
              <p className="text-[12px] text-on-surface-muted">
                <span className="font-semibold text-on-surface-subtle">Scoring:</span>{' '}
                {check.scoreReason}
              </p>
            )}

            {check.status !== 'PASS' &&
              (check.expectedCondition || unconfirmedNotes.length > 0) && (
                <div className="grid grid-cols-1 gap-3 pt-1 md:grid-cols-2">
                  {check.expectedCondition && (
                    <div className="flex flex-col gap-1 rounded-lg border border-outline-subtle bg-surface p-3.5">
                      <h3 className="text-[11px] font-semibold uppercase tracking-[0.3px] text-on-surface">
                        What good looks like
                      </h3>
                      <p className="break-words text-[13px] text-on-surface-subtle">
                        {check.expectedCondition}
                      </p>
                    </div>
                  )}

                  {unconfirmedNotes.length > 0 && (
                    <div className="flex flex-col gap-1 rounded-lg border border-outline-subtle bg-surface p-3.5">
                      <h3 className="text-[11px] font-semibold uppercase tracking-[0.3px] text-on-surface">
                        What we couldn&apos;t confirm
                      </h3>
                      <ul className="space-y-1 text-[13px] text-on-surface-subtle">
                        {unconfirmedNotes.map((note) => (
                          <li key={note} className="flex items-start gap-2">
                            <Info
                              className="mt-0.5 h-4 w-4 shrink-0 text-on-surface-muted"
                              aria-hidden="true"
                            />
                            <span className="break-words">{note}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
          </div>
        )}
      </div>
    </div>
  );
}

export function getRecheckDisplayMeta(outcome: RecheckCheckResult['outcome']) {
  if (outcome === 'FIXED') {
    return {
      badgeClass: 'bg-pass-container text-on-pass-container',
      badgeLabel: 'Fixed',
      bannerClass: 'border-pass/30 bg-pass-container text-on-pass-container',
      bannerTitle: 'Fixed!',
    };
  }
  if (outcome === 'ALREADY_OK') {
    return {
      badgeClass: 'bg-pass-container text-on-pass-container',
      badgeLabel: 'Already OK',
      bannerClass: 'border-pass/30 bg-pass-container text-on-pass-container',
      bannerTitle: 'Already passing.',
    };
  }
  if (outcome === 'NOT_YET') {
    return {
      badgeClass: 'bg-warn-container text-on-warn-container',
      badgeLabel: 'Not yet',
      bannerClass: 'border-warn/30 bg-warn-container text-on-warn-container',
      bannerTitle: 'Not yet fixed.',
    };
  }
  if (outcome === 'REGRESSED') {
    return {
      badgeClass: 'bg-error-container text-on-error-container',
      badgeLabel: 'Regressed',
      bannerClass: 'border-error/30 bg-error-container text-on-error-container',
      bannerTitle: 'Got worse since the scan.',
    };
  }
  return {
    badgeClass: 'bg-surface-muted text-on-surface-muted',
    badgeLabel: 'Unknown',
    bannerClass: 'border-outline bg-surface-subtle text-on-surface-subtle',
    bannerTitle: 'Unable to verify right now.',
  };
}

function formatScoreDeltaLabel(scoreDelta: number | null): string {
  if (scoreDelta === null || scoreDelta === 0) return '';
  return scoreDelta > 0 ? `, +${scoreDelta}` : `, ${scoreDelta}`;
}

function RecommendedFixesSection({
  recommendations,
  checks,
  dnsHostGuide,
  selectedProvider,
  detectedProvider,
  onProviderChange,
  expandedFixes,
  onToggleFix,
  onExpandAll,
  recheckResults,
  recheckingCheck,
  recheckErrors,
  onRecheckCheck,
  readOnly = false,
}: Readonly<{
  recommendations: ReportFixItem[];
  checks: PublicScanCheck[];
  dnsHostGuide: { provider: string | null; steps: string };
  selectedProvider: string;
  detectedProvider: string | null;
  onProviderChange: (provider: string) => void;
  expandedFixes: Set<string>;
  onToggleFix: (key: string) => void;
  onExpandAll: () => void;
  recheckResults: Record<string, RecheckCheckResult>;
  recheckingCheck: string | null;
  recheckErrors: Record<string, string>;
  onRecheckCheck: (checkType: string) => void;
  readOnly?: boolean;
}>) {
  if (recommendations.length === 0) return null;

  const allExpanded = recommendations.every((r) =>
    expandedFixes.has(`${r.affectedCheck}-${r.title}`),
  );
  const providerOptions = Array.from(
    new Set([...(detectedProvider ? [detectedProvider] : []), ...SELECTABLE_DNS_PROVIDERS]),
  );

  return (
    <section aria-labelledby="recommendations-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id="recommendations-heading"
          className="text-[18px] font-semibold leading-[26px] text-on-surface"
        >
          Recommended fixes ({recommendations.length})
        </h2>
        <div className="flex flex-wrap items-center gap-3 print:hidden">
          <label className="flex items-center gap-2 text-[12px] font-medium text-on-surface-subtle">
            <span>DNS host:</span>
            <select
              value={selectedProvider}
              onChange={(e) => onProviderChange(e.target.value)}
              className="rounded-lg border border-outline bg-surface px-2.5 py-1.5 text-[12px] font-semibold text-on-surface"
            >
              {providerOptions.map((provider) => (
                <option key={provider} value={provider}>
                  {provider}
                  {detectedProvider === provider ? ' (Detected)' : ''}
                </option>
              ))}
            </select>
          </label>
          {recommendations.length > 1 && (
            <button
              type="button"
              onClick={onExpandAll}
              className="cursor-pointer text-[13px] font-semibold text-primary hover:text-primary-hover"
            >
              {allExpanded ? 'Collapse all' : 'Expand all'}
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-4">
        {recommendations.map((rec, index) => {
          const fixKey = `${rec.affectedCheck}-${rec.title}`;
          const isOpen = expandedFixes.has(fixKey);
          const dnsRecord = getSuggestedDnsRecord(rec.affectedCheck, checks);
          const needsProviderValue =
            ['MX', 'DKIM', 'SPF', 'TLS_RPT', 'MTA_STS', 'CAA', 'FORGOTTEN_SERVICES'].includes(
              rec.affectedCheck,
            ) && !dnsRecord;
          const providerTitle = dnsHostGuide.provider ? ` in ${dnsHostGuide.provider}` : '';
          const recheck = recheckResults[rec.affectedCheck];
          const recheckMeta = recheck ? getRecheckDisplayMeta(recheck.outcome) : null;
          const recheckErr = recheckErrors[rec.affectedCheck];
          const isRechecking = recheckingCheck === rec.affectedCheck;

          return (
            <article
              key={fixKey}
              className="overflow-hidden rounded-xl border border-outline-subtle bg-surface print:break-inside-avoid"
            >
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => onToggleFix(fixKey)}
                className="flex w-full cursor-pointer items-center justify-between gap-4 px-6 py-4 text-left transition-colors hover:bg-surface-subtle"
              >
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5 sm:flex-nowrap">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-muted font-mono text-[12px] font-medium text-on-surface">
                    {index + 1}
                  </span>
                  <RecommendationSeverityBadge severity={rec.severity} />
                  <span className="shrink-0 rounded bg-surface-muted px-2 py-0.5 font-mono text-[12px] text-on-surface-subtle">
                    {rec.affectedCheck}
                  </span>
                  {recheckMeta && (
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${recheckMeta.badgeClass}`}
                    >
                      {recheckMeta.badgeLabel}
                    </span>
                  )}
                  <span className="truncate text-[15px] font-semibold text-on-surface">
                    {rec.title}
                  </span>
                </div>
                <AccordionChevron open={isOpen} />
              </button>

              <div
                className={
                  isOpen
                    ? 'flex flex-col gap-4 border-t border-outline-subtle bg-surface px-6 pb-6 pt-4'
                    : 'hidden flex-col gap-4 border-t border-outline-subtle bg-surface px-6 pb-6 pt-4 print:flex'
                }
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <p className="flex-1 text-[15px] leading-[22px] text-on-surface-subtle">
                    {rec.reason} {rec.suggestedAction}
                  </p>
                  {!readOnly && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={isRechecking}
                      onClick={() => onRecheckCheck(rec.affectedCheck)}
                      className="shrink-0 print:hidden"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${isRechecking ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>{isRechecking ? 'Checking...' : 'Check again'}</span>
                    </Button>
                  )}
                </div>

                {recheckErr && (
                  <div
                    role="alert"
                    className="rounded-lg border border-error/30 bg-error-container px-3 py-2 text-[12px] text-on-error-container"
                  >
                    {recheckErr}
                  </div>
                )}

                {recheck && recheckMeta && (
                  <div
                    role="status"
                    aria-live="polite"
                    className={`rounded-lg border px-3.5 py-2.5 text-[12px] ${recheckMeta.bannerClass}`}
                  >
                    <span className="font-semibold">{recheckMeta.bannerTitle}</span>{' '}
                    {recheck.summary}
                    {recheck.newScore !== null && (
                      <span className="ml-2 font-mono font-semibold">
                        (Score: {recheck.previousScore ?? '—'} → {recheck.newScore}/100
                        {formatScoreDeltaLabel(recheck.scoreDelta)})
                      </span>
                    )}
                  </div>
                )}

                {dnsRecord && (
                  <div className="overflow-hidden rounded-lg border border-outline-subtle bg-surface-subtle">
                    <div className="flex flex-col justify-between gap-3 border-b border-outline-subtle px-4 py-3 sm:flex-row sm:items-center">
                      <div className="min-w-0">
                        <span className="text-[13px] font-semibold text-on-surface">
                          Add or update {dnsRecord.recordType} record
                          {providerTitle}
                        </span>
                        <p className="text-[12px] text-on-surface-muted">{dnsHostGuide.steps}</p>
                      </div>
                      <CopyTextButton
                        text={dnsRecord.value}
                        label={`Copy ${dnsRecord.recordType} record value`}
                        buttonText="Copy value"
                      />
                    </div>
                    <div className="divide-y divide-outline-subtle">
                      <div className="grid grid-cols-12 items-center gap-4 px-4 py-2.5">
                        <span className="col-span-4 text-[11px] font-semibold uppercase tracking-[0.3px] text-on-surface-muted sm:col-span-2">
                          Type
                        </span>
                        <code className="col-span-8 font-mono text-[12px] text-on-surface sm:col-span-10">
                          {dnsRecord.recordType}
                        </code>
                      </div>
                      <div className="grid grid-cols-12 items-center gap-4 px-4 py-2.5">
                        <span className="col-span-4 text-[11px] font-semibold uppercase tracking-[0.3px] text-on-surface-muted sm:col-span-2">
                          Host / Name
                        </span>
                        <code className="col-span-8 font-mono text-[12px] text-on-surface sm:col-span-10">
                          {dnsRecord.host}
                        </code>
                      </div>
                      <div className="grid grid-cols-12 items-center gap-4 px-4 py-2.5">
                        <span className="col-span-4 text-[11px] font-semibold uppercase tracking-[0.3px] text-on-surface-muted sm:col-span-2">
                          Current
                        </span>
                        <code className="col-span-8 break-all font-mono text-[12px] text-on-surface-muted sm:col-span-10">
                          {dnsRecord.currentValue ?? 'None published'}
                        </code>
                      </div>
                      <div className="grid grid-cols-12 items-center gap-4 px-4 py-2.5">
                        <span className="col-span-4 text-[11px] font-semibold uppercase tracking-[0.3px] text-on-surface-muted sm:col-span-2">
                          New Value
                        </span>
                        <code className="col-span-8 break-all font-mono text-[12px] text-on-surface sm:col-span-10">
                          {dnsRecord.value}
                        </code>
                      </div>
                      {dnsRecord.ttl && (
                        <div className="grid grid-cols-12 items-center gap-4 px-4 py-2.5">
                          <span className="col-span-4 text-[11px] font-semibold uppercase tracking-[0.3px] text-on-surface-muted sm:col-span-2">
                            TTL
                          </span>
                          <code className="col-span-8 font-mono text-[12px] text-on-surface sm:col-span-10">
                            {dnsRecord.ttl}
                          </code>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {needsProviderValue && (
                  <p className="rounded-lg border border-warn/30 bg-warn-container px-4 py-3 text-[12px] text-on-warn-container">
                    The exact DNS value depends on your email or DNS provider.
                    Use the provider-generated record; no generic copyable
                    placeholder is shown.
                  </p>
                )}

                <div className="flex items-start gap-2.5 rounded-lg bg-primary-container px-4 py-3 text-on-primary-container">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <p className="text-[13px] leading-[18px]">
                    <strong>Safety note:</strong> {rec.limitationsOrPrerequisites}
                  </p>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function DiagnosticChecksSection({
  totalCount,
  attentionChecks,
  passedChecks,
  allChecks,
  activeTab,
  onSelectTab,
  expandedChecks,
  onToggleCheck,
}: Readonly<{
  totalCount: number;
  attentionChecks: PublicScanCheck[];
  passedChecks: PublicScanCheck[];
  allChecks: PublicScanCheck[];
  activeTab: CheckFilterTab;
  onSelectTab: (tab: CheckFilterTab) => void;
  expandedChecks: Set<string>;
  onToggleCheck: (checkType: string) => void;
}>) {
  let visibleChecks = allChecks;
  if (activeTab === 'attention') visibleChecks = attentionChecks;
  else if (activeTab === 'passed') visibleChecks = passedChecks;

  const tabs: Array<{ id: CheckFilterTab; label: string }> = [
    { id: 'attention', label: `Needs attention (${attentionChecks.length})` },
    { id: 'passed', label: `Passed (${passedChecks.length})` },
    { id: 'all', label: `All (${totalCount})` },
  ];

  let checksContent: React.ReactNode;
  if (totalCount === 0) {
    checksContent = (
      <div className="p-6 text-[14px] text-on-surface-muted">
        No check records were persisted for this scan.
      </div>
    );
  } else if (visibleChecks.length === 0) {
    checksContent = (
      <div className="p-6 text-[14px] text-on-surface-muted">No checks in this category.</div>
    );
  } else {
    checksContent = visibleChecks.map((check) => (
      <CheckRow
        key={check.checkType}
        check={check}
        expanded={expandedChecks.has(check.checkType)}
        onToggle={() => onToggleCheck(check.checkType)}
      />
    ));
  }

  return (
    <section aria-labelledby="checks-heading" className="flex flex-col gap-3">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <h2
          id="checks-heading"
          className="text-[18px] font-semibold leading-[26px] text-on-surface"
        >
          Diagnostic checks ({totalCount})
        </h2>

        {totalCount > 0 && (
          <div
            role="tablist"
            aria-label="Filter checks"
            className="inline-flex self-start rounded-full border border-outline-subtle bg-surface-muted p-1 sm:self-auto print:hidden"
          >
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => onSelectTab(tab.id)}
                className={`cursor-pointer rounded-full px-3.5 py-1 text-[11px] font-semibold transition-colors ${
                  activeTab === tab.id
                    ? 'bg-surface text-on-surface shadow-sm'
                    : 'text-on-surface-muted hover:text-on-surface'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="divide-y divide-outline-subtle overflow-hidden rounded-xl border border-outline-subtle bg-surface">
        {checksContent}
      </div>
    </section>
  );
}

function formatIpSummary(basics: DomainBasicsSummary): string {
  const parts: string[] = [];
  if (basics.ipv4.length > 0) parts.push(`${basics.ipv4.length} IPv4`);
  if (basics.ipv6.length > 0) parts.push(`${basics.ipv6.length} IPv6`);
  return parts.length > 0 ? parts.join(' + ') : 'None';
}

function formatIpDetails(basics: DomainBasicsSummary): string {
  const parts: string[] = [];
  if (basics.ipv4.length > 0) parts.push(`A: ${basics.ipv4.join(', ')}`);
  if (basics.ipv6.length > 0) parts.push(`AAAA: ${basics.ipv6.join(', ')}`);
  return parts.length > 0 ? parts.join(' • ') : 'No A/AAAA records';
}

function formatNameserverBadge(nameservers: string[]): string {
  const nsCount = nameservers.length;
  const dnsNote = describeDnsProvider(nameservers);
  if (!dnsNote) {
    return `${nsCount} nameservers`;
  }
  const provider = dnsNote
    .replace('DNS appears to be managed by ', '')
    .replace('Nameservers are hosted at ', '');
  return `${nsCount} (${provider})`;
}

function DomainBasicsPanel({ basics }: Readonly<{ basics: DomainBasicsSummary }>) {
  const [showDetails, setShowDetails] = useState(false);

  return (
    <div>
      <button
        type="button"
        aria-expanded={showDetails}
        onClick={() => setShowDetails((prev) => !prev)}
        className="grid w-full cursor-pointer grid-cols-1 gap-4 px-6 py-4 text-left transition-colors hover:bg-surface-subtle md:grid-cols-2"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Globe className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="text-[13px] font-semibold text-on-surface">Web address</span>
          </div>
          <span className="whitespace-nowrap rounded-full bg-surface-muted px-2.5 py-0.5 font-mono text-[12px] text-on-surface-subtle">
            {formatIpSummary(basics)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Server className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="text-[13px] font-semibold text-on-surface">Nameservers</span>
          </div>
          <span className="truncate whitespace-nowrap rounded-full bg-surface-muted px-2.5 py-0.5 font-mono text-[12px] text-on-surface-subtle">
            {formatNameserverBadge(basics.nameservers)}
          </span>
        </div>
      </button>

      <div
        className={
          showDetails
            ? 'grid grid-cols-1 gap-4 border-t border-outline-subtle bg-surface-subtle px-6 py-4 md:grid-cols-2'
            : 'hidden grid-cols-1 gap-4 border-t border-outline-subtle bg-surface-subtle px-6 py-4 md:grid-cols-2 print:grid'
        }
      >
        <div className="flex flex-col gap-1 rounded-lg border border-outline-subtle bg-surface p-3.5">
          <span className="text-[11px] font-semibold uppercase tracking-[0.3px] text-on-surface-muted">
            A / AAAA Records
          </span>
          <code className="font-mono text-[12px] text-on-surface">{formatIpDetails(basics)}</code>
        </div>
        <div className="flex flex-col gap-1 rounded-lg border border-outline-subtle bg-surface p-3.5">
          <span className="text-[11px] font-semibold uppercase tracking-[0.3px] text-on-surface-muted">
            Authoritative Nameservers
          </span>
          <code className="break-all font-mono text-[12px] text-on-surface">
            {basics.nameservers.length > 0 ? basics.nameservers.join(', ') : 'No nameservers'}
          </code>
        </div>
      </div>
    </div>
  );
}

function buildContextLabel(
  optionalCount: number,
  showSpoof: boolean,
  scanNotesCount: number,
): string {
  const parts: string[] = [];
  if (optionalCount > 0) {
    parts.push(`Optional improvements (${optionalCount})`);
  }
  if (showSpoof) {
    parts.push('scammer preview');
  } else if (scanNotesCount > 0) {
    parts.push(`scan notes (${scanNotesCount})`);
  }
  return parts.join(' & ');
}

function OptionalContextPanel({
  optionalExtraRecommendations,
  spoofExample,
  limitations,
  dkimUnassessed,
  showContextSection,
  scanNotesCount,
}: Readonly<{
  optionalExtraRecommendations: ReportFixItem[];
  spoofExample: ReturnType<typeof getSpoofRiskExample>;
  limitations: string[];
  dkimUnassessed: boolean;
  showContextSection: boolean;
  scanNotesCount: number;
}>) {
  const [open, setOpen] = useState(false);
  const showSpoof = showContextSection && Boolean(spoofExample);
  const showNotes = showContextSection && scanNotesCount > 0;
  const label = buildContextLabel(
    optionalExtraRecommendations.length,
    showSpoof,
    showContextSection ? scanNotesCount : 0,
  );

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full cursor-pointer items-center justify-between gap-4 px-6 py-3.5 text-left transition-colors hover:bg-surface-subtle"
      >
        <span className="text-[13px] font-semibold text-on-surface">{label}</span>
        <AccordionChevron open={open} />
      </button>

      <div
        className={
          open
            ? 'flex flex-col gap-4 border-t border-outline-subtle bg-surface-subtle px-6 pb-5 pt-3'
            : 'hidden flex-col gap-4 border-t border-outline-subtle bg-surface-subtle px-6 pb-5 pt-3 print:flex'
        }
      >
        {optionalExtraRecommendations.length > 0 && (
          <div className="flex flex-col gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-[0.3px] text-on-surface-muted">
              Optional Hardening Recommendations
            </span>
            <ul className="space-y-2 text-[13px] text-on-surface-subtle">
              {optionalExtraRecommendations.map((rec) => (
                <li
                  key={`${rec.affectedCheck}-${rec.title}`}
                  className="flex items-start justify-between gap-3 rounded-lg border border-outline-subtle bg-surface px-3.5 py-2.5"
                >
                  <span>
                    <strong className="font-mono text-[12px] text-primary">
                      {rec.affectedCheck}
                    </strong>{' '}
                    <strong className="text-on-surface">{rec.title}:</strong> {rec.suggestedAction}
                  </span>
                  <CopyTextButton text={rec.suggestedAction} label={`Copy ${rec.title}`} compact />
                </li>
              ))}
            </ul>
          </div>
        )}

        {spoofExample && showContextSection && (
          <div className="flex flex-col gap-2 rounded-lg bg-warn-container p-4">
            <div className="flex items-center gap-1.5 text-on-warn-container">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="text-[11px] font-semibold uppercase tracking-[0.3px]">
                What a scammer could send right now
              </span>
            </div>
            <p className="text-[13px] text-on-warn-container/90">{spoofExample.reason}</p>
            <p className="rounded bg-surface p-3 font-mono text-[12px] text-on-surface">
              From: {spoofExample.fromAddress} — Subject: {spoofExample.subject}
            </p>
          </div>
        )}

        {showNotes && (
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-[0.3px] text-on-surface-muted">
              Scan Notes / Limitations
            </span>
            <ul className="list-disc space-y-1 pl-5 text-[12px] text-on-surface-muted">
              {dkimUnassessed && limitations.length === 0 && (
                <li>
                  {DKIM_UNASSESSED_MESSAGE} {DKIM_UNASSESSED_DETAIL}
                </li>
              )}
              {limitations.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

function DomainBasicsAndContextStrip({
  basics,
  optionalExtraRecommendations,
  spoofExample,
  limitations,
  dkimUnassessed,
  showContextSection,
}: Readonly<{
  basics?: DomainBasicsSummary;
  optionalExtraRecommendations: ReportFixItem[];
  spoofExample: ReturnType<typeof getSpoofRiskExample>;
  limitations: string[];
  dkimUnassessed: boolean;
  showContextSection: boolean;
}>) {
  const scanNotesCount = limitations.length + (dkimUnassessed && limitations.length === 0 ? 1 : 0);
  const hasContext =
    optionalExtraRecommendations.length > 0 ||
    (showContextSection && (Boolean(spoofExample) || scanNotesCount > 0));

  if (!basics && !hasContext) return null;

  return (
    <section
      aria-labelledby="appendix-heading"
      className="flex flex-col gap-3 print:break-inside-avoid"
    >
      <h2
        id="appendix-heading"
        className="text-[18px] font-semibold leading-[26px] text-on-surface"
      >
        Appendix: Domain Infrastructure &amp; Scan Context
      </h2>
      <div className="divide-y divide-outline-subtle overflow-hidden rounded-xl border border-outline-subtle bg-surface">
        {basics && <DomainBasicsPanel basics={basics} />}
        {hasContext && (
          <OptionalContextPanel
            optionalExtraRecommendations={optionalExtraRecommendations}
            spoofExample={spoofExample}
            limitations={limitations}
            dkimUnassessed={dkimUnassessed}
            showContextSection={showContextSection}
            scanNotesCount={scanNotesCount}
          />
        )}
      </div>
    </section>
  );
}

function isDmarcRuaTip(rec: { affectedCheck: string; title: string }): boolean {
  return rec.affectedCheck === 'DMARC' && rec.title === 'Add a DMARC reporting address (optional)';
}

function deriveReportState(report: PublicScanReportResponse) {
  const mainRecommendations = sortRecommendationsBySeverity(
    report.recommendations.filter(
      (rec) => MAIN_FIX_CHECK_TYPES.has(rec.affectedCheck) && !isDmarcRuaTip(rec),
    ),
  );
  const optionalExtraRecommendations = sortRecommendationsBySeverity(
    report.recommendations.filter(
      (rec) => EXTRA_PROTECTION_CHECK_TYPES.has(rec.affectedCheck) || isDmarcRuaTip(rec),
    ),
  );
  const limitations = (report.summary?.limitations ?? []).map((item) =>
    item.toLowerCase().includes("don't know your selector") ? DKIM_UNASSESSED_MESSAGE : item,
  );
  const mxCheck = report.checks.find((check) => check.checkType === 'MX');
  const isIntentionalNoEmailDomain = mxCheck?.evidenceSummary?.intentionalNoEmailDomain === true;
  const isNxdomain = report.checks.some((check) => check.evidenceSummary?.nxdomain === true);
  const dkimUnassessed = report.checks.some(
    (check) =>
      check.checkType === 'DKIM' && (check.status === 'SKIPPED' || check.status === 'NOT_ASSESSED'),
  );
  const attentionChecks = report.checks.filter((c) => c.status !== 'PASS');
  const passedChecks = report.checks.filter((c) => c.status === 'PASS');

  return {
    mainRecommendations,
    optionalExtraRecommendations,
    limitations,
    scannedAt: report.completedAt ?? report.requestedAt,
    attentionChecks,
    passedChecks,
    isIntentionalNoEmailDomain,
    isNxdomain,
    deliveryFallback: isIntentionalNoEmailDomain ? 'Not applicable' : 'Unavailable',
    failedMessage: isNxdomain
      ? "This domain doesn't exist"
      : "We couldn't reach DNS, please try again",
    dkimUnassessed,
  };
}

function DetectedPlatformsSection({
  platforms,
}: Readonly<{
  platforms: DetectedPlatformAssessment[];
}>) {
  if (platforms.length === 0) return null;

  return (
    <section aria-labelledby="who-sends-heading" className="flex flex-col gap-3">
      <div>
        <h2
          id="who-sends-heading"
          className="text-[18px] font-semibold leading-[26px] text-on-surface"
        >
          Who sends as you ({platforms.length})
        </h2>
        <p className="text-[13px] text-on-surface-muted">
          Sending services detected from your SPF, DKIM, and MX records.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {platforms.map((item) => {
          let badgeClass = 'bg-error-container text-on-error-container';
          let badgeText = 'Not authenticated';
          if (item.authStatus === 'FULLY_SET_UP') {
            badgeClass = 'bg-pass-container text-on-pass-container';
            badgeText = 'Fully set up';
          } else if (item.authStatus === 'PARTLY_SET_UP') {
            badgeClass = 'bg-warn-container text-on-warn-container';
            badgeText = 'Partly set up';
          }

          return (
            <div
              key={item.platform}
              className="flex flex-col gap-2.5 rounded-xl border border-outline-subtle bg-surface p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[15px] font-semibold text-on-surface">{item.platform}</span>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${badgeClass}`}
                >
                  {badgeText}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {item.evidence.map((ev) => (
                  <span
                    key={ev}
                    className="rounded bg-surface-muted px-2 py-0.5 font-mono text-[11px] text-on-surface-subtle"
                  >
                    {ev}
                  </span>
                ))}
              </div>
              {item.missingAuth && (
                <p className="text-[12px] font-medium text-on-warn-container">{item.missingAuth}</p>
              )}
              <p className="text-[12px] leading-[18px] text-on-surface-subtle">{item.setupSteps}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function SenderRulesSection({
  rules,
}: Readonly<{
  rules: SenderRuleChecklistItem[];
}>) {
  if (rules.length === 0) return null;

  return (
    <section aria-labelledby="sender-rules-heading" className="flex flex-col gap-3">
      <div>
        <h2
          id="sender-rules-heading"
          className="text-[18px] font-semibold leading-[26px] text-on-surface"
        >
          Gmail, Yahoo &amp; Outlook sender rules
        </h2>
        <p className="text-[13px] text-on-surface-muted">
          Bulk-sender requirements checked against your DNS records vs. metrics that require
          checking in your email platform.
        </p>
      </div>
      <div className="divide-y divide-outline-subtle overflow-hidden rounded-xl border border-outline-subtle bg-surface">
        {rules.map((rule) => {
          let pillClass = 'bg-surface-muted text-on-surface-muted';
          if (rule.status === 'PASS') {
            pillClass = 'bg-pass-container text-on-pass-container';
          } else if (rule.status === 'FAIL') {
            pillClass = 'bg-error-container text-on-error-container';
          } else if (rule.status === 'PLATFORM_CHECK') {
            pillClass = 'bg-primary-container text-on-primary-container';
          }

          return (
            <div
              key={rule.id}
              className="flex flex-col justify-between gap-2 px-5 py-3.5 sm:flex-row sm:items-center"
            >
              <div className="min-w-0">
                <p className="text-[14px] font-semibold text-on-surface">{rule.rule}</p>
                <p className="text-[12px] text-on-surface-muted">{rule.detail}</p>
              </div>
              <span
                className={`shrink-0 self-start rounded-full px-2.5 py-1 text-[11px] font-semibold sm:self-center ${pillClass}`}
              >
                {rule.statusLabel}
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function CustomDkimSelectorBox({
  selector,
  onSelectorChange,
  onSubmit,
  isLoading,
  error,
  result,
}: Readonly<{
  selector: string;
  onSelectorChange: (value: string) => void;
  onSubmit: () => void;
  isLoading: boolean;
  error: string | null;
  result: CustomDkimSelectorResult | null;
}>) {
  return (
    <div className="rounded-xl border border-outline-subtle bg-surface p-4 print:hidden">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
      >
        <label className="flex flex-1 flex-col gap-1 text-[12px] font-semibold text-on-surface-subtle">
          <span>Check a custom DKIM selector</span>
          <input
            type="text"
            value={selector}
            onChange={(e) => onSelectorChange(e.target.value)}
            placeholder="e.g. kl, s1, google, mail"
            className="rounded-lg border border-outline bg-surface px-3 py-2 font-mono text-[13px] font-normal text-on-surface"
          />
        </label>
        <Button type="submit" size="sm" disabled={isLoading || !selector.trim()}>
          {isLoading ? 'Checking...' : 'Check DKIM Selector'}
        </Button>
      </form>
      {error && (
        <p role="alert" className="mt-2 text-[12px] text-error">
          {error}
        </p>
      )}
      {result && (
        <div
          role="status"
          aria-live="polite"
          className={`mt-3 rounded-lg border px-3 py-2 text-[12px] ${getCustomSelectorToneClass(result)}`}
        >
          <p className="font-semibold">
            {result.fqdn} — {result.detail}
          </p>
          {result.record && (
            <code className="mt-1 block break-all font-mono text-[11px] opacity-85">
              {result.record}
            </code>
          )}
          {result.cnameTarget && (
            <p className="mt-1">
              CNAME target: <code className="font-mono">{result.cnameTarget}</code>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function getCustomSelectorToneClass(result: CustomDkimSelectorResult): string {
  if (result.validKey) {
    return 'border-pass/30 bg-pass-container text-on-pass-container';
  }
  if (result.status === 'DNS_ERROR') {
    return 'border-warn/30 bg-warn-container text-on-warn-container';
  }
  return 'border-outline bg-surface-subtle text-on-surface-subtle';
}

function scoreBarColor(value: number | null): string {
  if (value === null) return 'bg-surface-muted';
  if (value >= 85) return 'bg-pass';
  if (value >= 60) return 'bg-warn';
  return 'bg-error';
}

export function extractSavedRecheckState(
  history: ScanRecheckHistoryItem[],
  domain: string,
): {
  latestChecks: Record<string, RecheckCheckResult>;
  latestSelectorResult: CustomDkimSelectorResult | null;
} {
  const latestChecks: Record<string, RecheckCheckResult> = {};
  for (const item of history) {
    if (item.resultKind === 'SINGLE_CHECK' && !latestChecks[item.checkType]) {
      latestChecks[item.checkType] = {
        checkType: item.checkType,
        previousStatus: item.previousStatus,
        currentStatus: item.currentStatus,
        outcome:
          item.outcome === 'FIXED' ||
          item.outcome === 'ALREADY_OK' ||
          item.outcome === 'NOT_YET' ||
          item.outcome === 'REGRESSED'
            ? item.outcome
            : 'UNKNOWN',
        previousScore: item.previousScore,
        newScore: item.newScore,
        scoreDelta: item.scoreDelta,
        newGrade: item.newGrade,
        summary: item.summary ?? '',
        observedValue: item.observedValue,
        evidence: item.evidence,
        dnsRecords: item.dnsRecords,
        checkedAt: item.checkedAt,
      };
    }
  }

  let latestSelectorResult: CustomDkimSelectorResult | null = null;
  const latestSelector = history.find((item) => item.resultKind === 'CUSTOM_DKIM_SELECTOR');
  if (latestSelector?.selector && isCustomDkimStatus(latestSelector.outcome)) {
    const selector = latestSelector.selector;
    latestSelectorResult = {
      selector,
      fqdn: `${selector}._domainkey.${domain}`,
      status: latestSelector.outcome,
      validKey: latestSelector.outcome === 'VALID',
      keyType: null,
      keyBits: null,
      record: latestSelector.observedValue,
      cnameTarget:
        typeof latestSelector.evidence.cnameTarget === 'string'
          ? latestSelector.evidence.cnameTarget
          : null,
      detail: latestSelector.summary ?? 'Saved DKIM selector result.',
    };
  }

  return { latestChecks, latestSelectorResult };
}

export function ScanReportBody({
  report,
  enteredDomain,
  scanToken,
  actions,
  readOnly = false,
  pdfPath,
}: Readonly<{
  report: PublicScanReportResponse;
  /** API path of the server-generated PDF for this report (omitted when unavailable). */
  pdfPath?: string;
  enteredDomain?: string | null;
  scanToken?: string | null;
  actions?: ReactNode;
  /** Shared-link view: no re-checks or selector tests (they need an owner session). */
  readOnly?: boolean;
}>) {
  const {
    mainRecommendations,
    optionalExtraRecommendations,
    limitations,
    scannedAt,
    attentionChecks,
    passedChecks,
    isIntentionalNoEmailDomain,
    isNxdomain,
    deliveryFallback,
    failedMessage,
    dkimUnassessed,
  } = deriveReportState(report);

  const firstFixKey = mainRecommendations[0]
    ? `${mainRecommendations[0].affectedCheck}-${mainRecommendations[0].title}`
    : null;

  const [copiedFixes, setCopiedFixes] = useState(false);
  const [copyFixesError, setCopyFixesError] = useState<string | null>(null);
  const [activeCheckTab, setActiveCheckTab] = useState<CheckFilterTab>(() =>
    attentionChecks.length > 0 ? 'attention' : 'all',
  );
  const [expandedChecks, setExpandedChecks] = useState<Set<string>>(new Set());
  const [expandedFixes, setExpandedFixes] = useState<Set<string>>(() =>
    firstFixKey ? new Set([firstFixKey]) : new Set(),
  );

  const plainSummary =
    report.status !== 'FAILED'
      ? buildPlainEnglishSummary({
          domain: report.domain,
          isIntentionalNoEmailDomain,
          dkimUnassessed,
          mainRecommendations,
        })
      : null;
  const spoofExample =
    report.status !== 'FAILED'
      ? getSpoofRiskExample(report.domain, report.checks, isIntentionalNoEmailDomain)
      : null;
  const detectedGuide = getDnsHostInstructions(report.summary?.domainBasics?.nameservers ?? []);
  const [selectedDnsProvider, setSelectedDnsProvider] = useState<string>(
    () => detectedGuide.provider ?? SELECTABLE_DNS_PROVIDERS[0],
  );
  const dnsHostGuide = getDnsHostInstructionsForProvider(selectedDnsProvider);

  const [customSelector, setCustomSelector] = useState('');
  const [customSelectorLoading, setCustomSelectorLoading] = useState(false);
  const [customSelectorError, setCustomSelectorError] = useState<string | null>(null);
  const [customSelectorResult, setCustomSelectorResult] = useState<CustomDkimSelectorResult | null>(
    null,
  );

  const [recheckResults, setRecheckResults] = useState<Record<string, RecheckCheckResult>>({});
  const [recheckingCheck, setRecheckingCheck] = useState<string | null>(null);
  const [recheckErrors, setRecheckErrors] = useState<Record<string, string>>({});
  const historyQuery = useQuery({
    queryKey: ['scan-recheck-results', report.scanId, Boolean(scanToken)],
    enabled: !readOnly,
    queryFn: () => {
      const endpoint = scanToken
        ? `/public/scans/${encodeURIComponent(report.scanId)}/recheck-results`
        : `/scans/${encodeURIComponent(report.scanId)}/recheck-results`;
      return apiRequest<ScanRecheckHistoryItem[]>(endpoint, {
        scanToken: scanToken ?? undefined,
      });
    },
  });

  useEffect(() => {
    const history = historyQuery.data;
    if (!history) return;

    const { latestChecks, latestSelectorResult } = extractSavedRecheckState(
      history,
      report.domain,
    );
    setRecheckResults((current) => ({ ...latestChecks, ...current }));
    if (latestSelectorResult) {
      setCustomSelectorResult((current) => current ?? latestSelectorResult);
      setCustomSelector((current) => current || latestSelectorResult.selector);
    }
  }, [historyQuery.data, report.domain]);

  const handleCheckCustomSelector = async () => {
    const trimmed = customSelector.trim();
    if (!trimmed) return;
    setCustomSelectorLoading(true);
    setCustomSelectorError(null);
    try {
      const endpoint = scanToken
        ? `/public/scans/${encodeURIComponent(report.scanId)}/dkim-selector`
        : `/scans/${encodeURIComponent(report.scanId)}/dkim-selector`;
      const res = await apiRequest<CustomDkimSelectorResult>(endpoint, {
        method: 'POST',
        scanToken: scanToken ?? undefined,
        body: { selector: trimmed },
      });
      setCustomSelectorResult(res);
    } catch (err: unknown) {
      setCustomSelectorError(err instanceof Error ? err.message : 'Unable to check DKIM selector.');
    } finally {
      setCustomSelectorLoading(false);
    }
  };

  const handleRecheckFix = async (checkType: string) => {
    setRecheckingCheck(checkType);
    setRecheckErrors((prev) => {
      const next = { ...prev };
      delete next[checkType];
      return next;
    });
    try {
      const endpoint = scanToken
        ? `/public/scans/${encodeURIComponent(report.scanId)}/recheck-check`
        : `/scans/${encodeURIComponent(report.scanId)}/recheck-check`;
      const res = await apiRequest<RecheckCheckResult>(endpoint, {
        method: 'POST',
        scanToken: scanToken ?? undefined,
        body: { checkType },
      });
      setRecheckResults((prev) => ({ ...prev, [checkType]: res }));
    } catch (err: unknown) {
      setRecheckErrors((prev) => ({
        ...prev,
        [checkType]: err instanceof Error ? err.message : 'Unable to recheck DNS right now.',
      }));
    } finally {
      setRecheckingCheck(null);
    }
  };

  const toggleCheck = (checkType: string) => {
    setExpandedChecks((prev) => {
      const next = new Set(prev);
      if (next.has(checkType)) next.delete(checkType);
      else next.add(checkType);
      return next;
    });
  };

  const toggleFix = (key: string) => {
    setExpandedFixes((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleAllFixes = () => {
    const allKeys = mainRecommendations.map((r) => `${r.affectedCheck}-${r.title}`);
    const allOpen = allKeys.every((k) => expandedFixes.has(k));
    setExpandedFixes(allOpen ? new Set() : new Set(allKeys));
  };

  const unassessedCount = report.checks.filter(
    (c) => c.status === 'SKIPPED' || c.status === 'NOT_ASSESSED' || c.status === 'INFO',
  ).length;
  const actionRequiredCount = report.checks.filter(
    (c) => c.status === 'FAIL' || c.status === 'WARNING' || c.status === 'ERROR',
  ).length;

  return (
    <div className="flex flex-col gap-8">
      {/* 1. Report Cover Header Strip */}
      <section
        aria-label="Report metadata"
        className="flex flex-col justify-between gap-5 lg:flex-row lg:items-start"
      >
        <div className="flex min-w-0 flex-col gap-2">
          <div className="inline-flex items-center gap-1.5 text-on-surface-muted">
            <FileText className="h-4 w-4 text-primary" aria-hidden="true" />
            <span className="text-[11px] font-semibold uppercase tracking-[0.3px]">
              Domain Email Health &amp; Security Report
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <h1 className="min-w-0 break-all font-mono text-[26px] font-bold leading-[34px] tracking-[-0.25px] text-on-surface sm:text-[32px] sm:leading-[40px]">
              {report.domain}
            </h1>
            <StatusBadge status={report.status} />
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] tabular-nums text-on-surface-muted">
            <span>Scanned {new Date(scannedAt).toLocaleString('en-GB')}</span>
            {report.expiresAt && (
              <span>Report expires {new Date(report.expiresAt).toLocaleDateString('en-GB')}</span>
            )}
          </div>

          {enteredDomain && enteredDomain !== report.domain && (
            <p className="self-start rounded-md border border-outline-subtle bg-surface px-3 py-2 text-[13px] text-on-surface-subtle">
              You entered <span className="font-mono text-on-surface">{enteredDomain}</span> — we
              checked <span className="font-mono text-on-surface">{report.domain}</span> because
              email security is set for the main domain.
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-col items-start gap-1 lg:items-end print:hidden">
          <div className="flex flex-wrap items-center gap-2.5">
            {report.recommendations.length > 0 && (
              <Button
                variant="secondary"
                size="sm"
                onClick={async () => {
                  setCopyFixesError(null);
                  const text = report.recommendations
                    .map(
                      (r, i) =>
                        `${i + 1}. [${r.severity}] ${r.title} (${r.affectedCheck})\n   Why: ${r.reason}\n   Fix: ${r.suggestedAction}`,
                    )
                    .join('\n\n');
                  const ok = await copyTextSafely(
                    `Email Health Fixes for ${report.domain}\n\n${text}`,
                  );
                  if (ok) {
                    setCopiedFixes(true);
                    setTimeout(() => setCopiedFixes(false), 2000);
                  } else {
                    setCopyFixesError('Copy failed. Please use Print / PDF or copy individually.');
                  }
                }}
              >
                {copiedFixes ? (
                  <Check className="h-4 w-4 text-pass" aria-hidden="true" />
                ) : (
                  <Copy className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{copiedFixes ? 'Copied' : 'Copy Fixes'}</span>
              </Button>
            )}
            {pdfPath && report.status !== 'FAILED' && (
              <DownloadButton
                path={pdfPath}
                fallbackFileName={`email-health-${report.domain}.pdf`}
                label="Download PDF"
                scanToken={scanToken}
              />
            )}
            <Button variant="secondary" size="sm" onClick={() => window.print()}>
              <Printer className="h-4 w-4" aria-hidden="true" />
              <span>Print</span>
            </Button>
            {actions}
          </div>
          {copyFixesError && (
            <span role="alert" className="text-[12px] text-error">
              {copyFixesError}
            </span>
          )}
        </div>
      </section>

      {/* 2. Executive Scorecard & Verdict Card */}
      {report.status !== 'FAILED' ? (
        <section
          aria-label="Overall score and verdict"
          className="grid grid-cols-1 items-center gap-6 rounded-xl border border-outline-subtle bg-surface p-6 shadow-sm sm:p-7 lg:grid-cols-12 lg:gap-8 print:break-inside-avoid print:shadow-none"
        >
          {/* Left (5 cols): Overall Scorecard */}
          <div className="flex flex-col gap-4 lg:col-span-5 lg:border-r lg:border-outline-subtle lg:pr-6">
            <div className="flex items-center gap-5">
              <div
                className={`flex h-20 w-20 shrink-0 items-center justify-center rounded-xl ${gradeBadgeClasses(
                  report.scores.grade,
                )}`}
              >
                <span className="text-[40px] font-bold leading-none">
                  {report.scores.grade ?? '—'}
                </span>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-[0.3px] text-on-surface-muted">
                  Overall Audit Score
                </span>
                <div className="flex items-baseline gap-1.5 tabular-nums">
                  <span className="font-mono text-[32px] font-bold leading-none text-on-surface">
                    {report.scores.total !== null ? `${report.scores.total}/100` : '—/100'}
                  </span>
                </div>
              </div>
            </div>

            {report.scores.scoreExplanation && (
              <div className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn-container/60 px-3 py-2 text-[12px] leading-[17px] text-on-warn-container">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{report.scores.scoreExplanation}</span>
              </div>
            )}

            {/* Sub-score Progress Meters */}
            <div className="flex flex-col gap-2.5 pt-1">
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-[13px]">
                  <span className="font-semibold text-on-surface-subtle">Email Delivery</span>
                  <span className="font-mono text-[12px] font-medium tabular-nums text-on-surface">
                    {report.scores.delivery !== null
                      ? `${report.scores.delivery}/100`
                      : deliveryFallback}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                  <div
                    className={`h-full rounded-full transition-all ${scoreBarColor(
                      report.scores.delivery,
                    )}`}
                    style={{
                      width: `${report.scores.delivery !== null ? Math.max(0, Math.min(100, report.scores.delivery)) : 0}%`,
                    }}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-[13px]">
                  <span className="font-semibold text-on-surface-subtle">Domain Security</span>
                  <span className="font-mono text-[12px] font-medium tabular-nums text-on-surface">
                    {report.scores.security !== null
                      ? `${report.scores.security}/100`
                      : 'Unavailable'}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                  <div
                    className={`h-full rounded-full transition-all ${scoreBarColor(
                      report.scores.security,
                    )}`}
                    style={{
                      width: `${report.scores.security !== null ? Math.max(0, Math.min(100, report.scores.security)) : 0}%`,
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Assessment Coverage Line */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-outline-subtle pt-2.5">
              {typeof report.summary?.assessedCount === 'number' &&
              typeof report.summary?.totalChecksCount === 'number' &&
              report.summary.totalChecksCount > 0 ? (
                <p className="text-[12px] tabular-nums text-on-surface-muted">
                  {report.summary.assessedCount} of {report.summary.totalChecksCount} checks
                  assessed
                  {report.status === 'PARTIAL'
                    ? ' · Incomplete assessment (unassessed checks excluded from score)'
                    : ''}
                </p>
              ) : (
                <p className="text-[12px] text-on-surface-muted">
                  Evidence-based DNS &amp; RDAP audit
                </p>
              )}
              <Link
                href="/how-scoring-works"
                className="whitespace-nowrap text-[12px] font-semibold text-primary hover:underline print:hidden"
              >
                How scoring works
              </Link>
            </div>
          </div>

          {/* Right (7 cols): Executive Verdict & Check Summary */}
          <div className="flex flex-col gap-4 lg:col-span-7">
            {plainSummary && (
              <div className="flex flex-col gap-1.5">
                <h2 className="text-[22px] font-semibold leading-[30px] tracking-[-0.15px] text-on-surface">
                  {plainSummary.headline}
                </h2>
                <p className="text-[15px] leading-[22px] text-on-surface-subtle">
                  {plainSummary.detail}
                </p>
              </div>
            )}

            {/* Compact 3-pill Check Breakdown */}
            {report.checks.length > 0 && (
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-pass-container px-3 py-1 font-mono text-[12px] font-medium tabular-nums text-on-pass-container">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Passed: {passedChecks.length}</span>
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-warn-container px-3 py-1 font-mono text-[12px] font-medium tabular-nums text-on-warn-container">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Needs Attention: {actionRequiredCount}</span>
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-unassessed-container px-3 py-1 font-mono text-[12px] font-medium tabular-nums text-on-unassessed-container">
                  <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Unassessed: {unassessedCount}</span>
                </span>
              </div>
            )}

            {/* Subtle DNS Propagation Notice */}
            <div className="flex items-center gap-2 rounded-lg border border-outline-subtle bg-surface-subtle px-3.5 py-2.5">
              <Clock className="h-4 w-4 shrink-0 text-on-surface-muted" aria-hidden="true" />
              <p className="text-[13px] text-on-surface-muted">
                DNS changes can take a while to appear. If you just fixed something, wait a little
                and scan again.
              </p>
            </div>
          </div>
        </section>
      ) : (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-error/30 bg-error-container p-5 text-on-error-container"
        >
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div>
            <h2 className="text-[18px] font-semibold">{failedMessage}</h2>
            <p className="mt-1 text-[14px]">
              {isNxdomain
                ? 'No public DNS records exist for this domain, so scoring was skipped.'
                : 'DNS lookups failed or timed out across checks. Please retry in a moment.'}
            </p>
          </div>
        </div>
      )}

      {/* 3. Recommended Fixes */}
      <RecommendedFixesSection
        recommendations={mainRecommendations}
        checks={report.checks}
        dnsHostGuide={dnsHostGuide}
        selectedProvider={selectedDnsProvider}
        detectedProvider={detectedGuide.provider}
        onProviderChange={setSelectedDnsProvider}
        expandedFixes={expandedFixes}
        onToggleFix={toggleFix}
        onExpandAll={toggleAllFixes}
        recheckResults={recheckResults}
        recheckingCheck={recheckingCheck}
        recheckErrors={recheckErrors}
        readOnly={readOnly}
        onRecheckCheck={(checkType) => {
          void handleRecheckFix(checkType);
        }}
      />

      {/* 3b. Who Sends As You & Sender Rules */}
      {report.detectedPlatforms && report.detectedPlatforms.length > 0 && (
        <DetectedPlatformsSection platforms={report.detectedPlatforms} />
      )}
      {report.senderRules && report.senderRules.length > 0 && (
        <SenderRulesSection rules={report.senderRules} />
      )}

      {/* 4. Diagnostic Checks (Filterable Tabs) */}
      <DiagnosticChecksSection
        totalCount={report.checks.length}
        attentionChecks={attentionChecks}
        passedChecks={passedChecks}
        allChecks={report.checks}
        activeTab={activeCheckTab}
        onSelectTab={setActiveCheckTab}
        expandedChecks={expandedChecks}
        onToggleCheck={toggleCheck}
      />

      {report.status !== 'FAILED' && !readOnly && (
        <CustomDkimSelectorBox
          selector={customSelector}
          onSelectorChange={setCustomSelector}
          onSubmit={() => {
            void handleCheckCustomSelector();
          }}
          isLoading={customSelectorLoading}
          error={customSelectorError}
          result={customSelectorResult}
        />
      )}
      {historyQuery.isError && (
        <p role="alert" className="text-[12px] text-error">
          Could not load earlier verification results. New checks can still be run.
        </p>
      )}

      {/* 5. Domain Basics & Additional Context Strip */}
      <DomainBasicsAndContextStrip
        basics={report.status !== 'FAILED' ? report.summary?.domainBasics : undefined}
        optionalExtraRecommendations={optionalExtraRecommendations}
        spoofExample={spoofExample}
        limitations={limitations}
        dkimUnassessed={dkimUnassessed}
        showContextSection={report.status !== 'FAILED'}
      />
    </div>
  );
}
