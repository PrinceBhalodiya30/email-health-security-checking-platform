'use client';

import { needsAttentionStatus } from '../utils/check-status';
import { StatusBadge,gradeToneClasses } from '@/components/ui/badge';
import { RowMenu, type RowMenuItem } from '@/components/ui/table-cells';
import {
SELECTABLE_DNS_PROVIDERS,
buildPlainEnglishSummary,
getDnsHostInstructions,
getDnsHostInstructionsForProvider,
getSpoofRiskExample,
sortRecommendationsBySeverity
} from '@/features/reports/utils/check-evidence-mapper';
import { apiDownload, apiRequest } from '@/lib/api/client';
import {
CustomDkimSelectorResult,
PublicScanReportResponse,
RecheckCheckResult,
ScanRecheckHistoryItem
} from '@/types/public-scan';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
AlertCircle,
AlertTriangle,

CheckCircle2,
Clock,

FileText,
HelpCircle

} from 'lucide-react';
import Link from 'next/link';
import { ReactNode,useEffect,useMemo,useState } from 'react';
import { BimiReadinessCard } from './report/bimi-readiness-card';
import { DiagnosticChecksSection } from './report/diagnostic-checks';
import { DomainBasicsAndContextStrip } from './report/domain-context-panels';
import { CustomDkimSelectorBox,DetectedPlatformsSection,SenderRulesSection,scoreBarColor } from './report/platform-sections';
import { RecommendedFixesSection } from './report/recommended-fixes';
import { CheckFilterTab,DKIM_UNASSESSED_MESSAGE,EXTRA_PROTECTION_CHECK_TYPES,MAIN_FIX_CHECK_TYPES,copyTextSafely,isCustomDkimStatus } from './report/report-shared';

export { getRecheckDisplayMeta } from './report/check-row';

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
      keyType:
        typeof latestSelector.evidence.keyType === 'string'
          ? latestSelector.evidence.keyType
          : null,
      keyBits:
        typeof latestSelector.evidence.keyBits === 'number'
          ? latestSelector.evidence.keyBits
          : null,
      record: latestSelector.observedValue,
      cnameTarget:
        typeof latestSelector.evidence.cnameTarget === 'string'
          ? latestSelector.evidence.cnameTarget
          : null,
      detail: latestSelector.summary ?? 'Saved DKIM selector result.',
      previousScore: latestSelector.previousScore,
      newScore: latestSelector.newScore,
      scoreDelta: latestSelector.scoreDelta,
      newGrade: latestSelector.newGrade,
    };
  }

  return { latestChecks, latestSelectorResult };
}

export function ScanReportBody({
  report: fullReport,
  enteredDomain,
  scanToken,
  actions,
  planPanel,
  fixActions,
  readOnly = false,
  pdfPath,
}: Readonly<{
  report: PublicScanReportResponse;
  /** API path of the server-generated PDF for this report (omitted when unavailable). */
  pdfPath?: string;
  enteredDomain?: string | null;
  scanToken?: string | null;
  actions?: ReactNode;
  /** Plan options shown right after the recommended fixes. */
  planPanel?: ReactNode;
  /** Next-step links under each recommended fix (signed-in dashboard view only). */
  fixActions?: (checkType: string) => ReactNode;
  /** Shared-link view: no re-checks or selector tests (they need an owner session). */
  readOnly?: boolean;
}>) {
  // BIMI is informational: keep it out of every scored/counted view and render it in its own card.
  const bimiCheck = fullReport.checks.find((c) => c.checkType === 'BIMI');
  const report = useMemo(
    () => ({ ...fullReport, checks: fullReport.checks.filter((c) => c.checkType !== 'BIMI') }),
    [fullReport],
  );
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

  const [technicalOpen, setTechnicalOpen] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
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

  const queryClient = useQueryClient();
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

  // A collapsed section would be missing from a printed or saved report, so open it for printing.
  useEffect(() => {
    const open = () => setTechnicalOpen(true);
    window.addEventListener('beforeprint', open);
    return () => window.removeEventListener('beforeprint', open);
  }, []);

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
      void queryClient.invalidateQueries({
        queryKey: ['scan-recheck-results', report.scanId, Boolean(scanToken)],
      });
      void queryClient.invalidateQueries({
        queryKey: [scanToken ? 'public-scan-report' : 'scan-report', report.scanId],
      });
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
      void queryClient.invalidateQueries({
        queryKey: ['scan-recheck-results', report.scanId, Boolean(scanToken)],
      });
      void queryClient.invalidateQueries({
        queryKey: [scanToken ? 'public-scan-report' : 'scan-report', report.scanId],
      });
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
    (c) => needsAttentionStatus(c.status),
  ).length;

  const exportItems: RowMenuItem[] = [];
  if (report.recommendations.length > 0) {
    exportItems.push({
      label: 'Copy fixes',
      onSelect: () => {
        setCopyFixesError(null);
        const text = report.recommendations
          .map(
            (r, i) =>
              `${i + 1}. [${r.severity}] ${r.title} (${r.affectedCheck})\n   Why: ${r.reason}\n   Fix: ${r.suggestedAction}`,
          )
          .join('\n\n');
        void copyTextSafely(`Email Health Fixes for ${report.domain}\n\n${text}`).then((ok) => {
          if (ok) {
            setExportNotice('Fixes copied to clipboard.');
            setTimeout(() => setExportNotice(null), 2500);
          } else {
            setCopyFixesError('Copy failed. Please use Print / PDF or copy individually.');
          }
        });
      },
    });
  }
  if (pdfPath && report.status !== 'FAILED') {
    exportItems.push({
      label: 'Download PDF',
      onSelect: () => {
        setCopyFixesError(null);
        setExportNotice('Preparing PDF...');
        apiDownload(pdfPath, `email-health-${report.domain}.pdf`, {
          scanToken: scanToken ?? undefined,
        })
          .then(() => setExportNotice(null))
          .catch((err: unknown) => {
            setExportNotice(null);
            setCopyFixesError(
              err instanceof Error ? err.message : 'Download failed. Please try again.',
            );
          });
      },
    });
  }
  exportItems.push({ label: 'Print', onSelect: () => window.print() });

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
            <span className="text-caption font-semibold uppercase tracking-[0.3px]">
              Domain Email Health &amp; Security Report
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <h1 className="min-w-0 break-all font-mono text-[26px] font-bold leading-[34px] tracking-[-0.25px] text-on-surface sm:text-[32px] sm:leading-[40px]">
              {report.domain}
            </h1>
            <StatusBadge status={report.status} />
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-body-sm tabular-nums text-on-surface-muted">
            <span>Scanned {new Date(scannedAt).toLocaleString('en-GB')}</span>
            {report.expiresAt && (
              <span>Report expires {new Date(report.expiresAt).toLocaleDateString('en-GB')}</span>
            )}
          </div>

          {enteredDomain && enteredDomain !== report.domain && (
            <p className="self-start rounded-md border border-outline-subtle bg-surface px-3 py-2 text-body-sm text-on-surface-subtle">
              You entered <span className="font-mono text-on-surface">{enteredDomain}</span> — we
              checked <span className="font-mono text-on-surface">{report.domain}</span> because
              email security is set for the main domain.
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-col items-start gap-1 lg:items-end print:hidden">
          <div className="flex flex-wrap items-center gap-2.5">
            <RowMenu label="Export report" items={exportItems} />
            {actions}
          </div>
          {copyFixesError && (
            <span role="alert" className="text-caption text-error">
              {copyFixesError}
            </span>
          )}
          {exportNotice && (
            <span role="status" className="text-caption text-on-surface-muted">
              {exportNotice}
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
                className={`flex h-20 w-20 shrink-0 items-center justify-center rounded-xl ${gradeToneClasses(
                  report.scores.grade,
                )}`}
              >
                <span className="text-[40px] font-bold leading-none">
                  {report.scores.grade ?? '—'}
                </span>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-caption font-semibold uppercase tracking-[0.3px] text-on-surface-muted">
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
              <div className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn-container/60 px-3 py-2 text-caption leading-[17px] text-on-warn-container">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{report.scores.scoreExplanation}</span>
              </div>
            )}

            {/* Sub-score Progress Meters */}
            <div className="flex flex-col gap-2.5 pt-1">
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-body-sm">
                  <span className="font-semibold text-on-surface-subtle">Email Delivery</span>
                  <span className="font-mono text-caption font-medium tabular-nums text-on-surface">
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
                <div className="flex items-center justify-between text-body-sm">
                  <span className="font-semibold text-on-surface-subtle">Domain Security</span>
                  <span className="font-mono text-caption font-medium tabular-nums text-on-surface">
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
                <p className="text-caption tabular-nums text-on-surface-muted">
                  {report.summary.assessedCount} of {report.summary.totalChecksCount} checks
                  assessed
                  {report.status === 'PARTIAL'
                    ? ' · Some checks couldn’t be completed, so they’re left out of your score'
                    : ''}
                </p>
              ) : (
                <p className="text-caption text-on-surface-muted">
                  Evidence-based DNS &amp; RDAP audit
                </p>
              )}
              <Link
                href="/how-scoring-works"
                className="whitespace-nowrap text-caption font-semibold text-primary hover:underline print:hidden"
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
                <p className="text-body leading-[22px] text-on-surface-subtle">
                  {plainSummary.detail}
                </p>
              </div>
            )}

            {/* Compact 3-pill Check Breakdown */}
            {report.checks.length > 0 && (
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-pass-container px-3 py-1 font-mono text-caption font-medium tabular-nums text-on-pass-container">
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Passed: {passedChecks.length}</span>
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-warn-container px-3 py-1 font-mono text-caption font-medium tabular-nums text-on-warn-container">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Needs Attention: {actionRequiredCount}</span>
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-unassessed-container px-3 py-1 font-mono text-caption font-medium tabular-nums text-on-unassessed-container">
                  <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Couldn’t check: {unassessedCount}</span>
                </span>
              </div>
            )}

            {mainRecommendations.length > 0 && (
              <div data-testid="report-top-priorities">
                <h3 className="text-body-sm font-semibold text-on-surface">
                  Fix these first
                </h3>
                <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-body-sm text-on-surface-subtle">
                  {mainRecommendations.slice(0, 3).map((rec) => (
                    <li key={`${rec.affectedCheck}-${rec.title}`}>
                      <a href="#recommendations-heading" className="hover:underline">
                        {rec.title}
                      </a>
                    </li>
                  ))}
                </ol>
                {planPanel && (
                  <p className="mt-2 text-caption text-on-surface-muted">
                    <a href="#plan-options" className="text-primary underline-offset-2 hover:underline">
                      Prefer hands-on help or monitoring? Compare your plan options ↓
                    </a>
                  </p>
                )}
              </div>
            )}

            {/* Subtle DNS Propagation Notice */}
            <div className="flex items-center gap-2 rounded-lg border border-outline-subtle bg-surface-subtle px-3.5 py-2.5">
              <Clock className="h-4 w-4 shrink-0 text-on-surface-muted" aria-hidden="true" />
              <p className="text-body-sm text-on-surface-muted">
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
            <p className="mt-1 text-body">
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
        domain={report.domain}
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
        rowActions={fixActions}
        onRecheckCheck={(checkType) => {
          void handleRecheckFix(checkType);
        }}
      />

      {planPanel && <div id="plan-options" className="scroll-mt-20">{planPanel}</div>}

      {/* Everything below the fixes is reference material for technical readers. */}
      <details
        open={technicalOpen}
        onToggle={(e) => setTechnicalOpen(e.currentTarget.open)}
        className="group rounded-xl border border-outline-subtle bg-surface"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-4 sm:px-6">
          <span>
            <span className="block text-h3 font-semibold text-on-surface">Technical details</span>
            <span className="block text-body-sm text-on-surface-muted">
              Every check we ran, who sends email as you, and extra settings. You do not need this to fix
              the problems above.
            </span>
          </span>
          <span className="shrink-0 text-body-sm font-semibold text-primary group-open:hidden">Show</span>
          <span className="hidden shrink-0 text-body-sm font-semibold text-primary group-open:inline">Hide</span>
        </summary>
        <div className="flex flex-col gap-6 border-t border-outline-subtle p-4 sm:p-6">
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

        <BimiReadinessCard check={bimiCheck} />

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
            dkimPassed={
              report.checks.find((c) => c.checkType === 'DKIM')?.status === 'PASS'
            }
          />
        )}
        {historyQuery.isError && (
          <p role="alert" className="text-caption text-error">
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
      </details>
    </div>
  );
}

