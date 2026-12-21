'use client';

import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
SELECTABLE_DNS_PROVIDERS,
getSuggestedDnsRecord
} from '@/features/reports/utils/check-evidence-mapper';
import {
PublicScanCheck,
RecheckCheckResult
} from '@/types/public-scan';
import {
RefreshCw,
ShieldCheck
} from 'lucide-react';
import { formatScoreDeltaLabel,getRecheckDisplayMeta } from './check-row';
import { AccordionChevron,CopyTextButton,RecommendationSeverityBadge,ReportFixItem } from './report-shared';
import { Select } from '@/components/ui/field';
import { humanizeEnum } from '@/features/notifications/alert-labels';

export function RecommendedFixesSection({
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
  domain,
  rowActions,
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
  domain?: string;
  /** Optional next-step links under each fix (signed-in report only). */
  rowActions?: (checkType: string) => ReactNode;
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
          <label className="flex items-center gap-2 text-caption font-medium text-on-surface-subtle">
            <span>DNS host:</span>
            <Select
              value={selectedProvider}
              onChange={(e) => onProviderChange(e.target.value)}
              className="w-auto rounded-lg border border-outline bg-surface px-2.5 py-1.5 text-caption font-semibold text-on-surface"
            >
              {providerOptions.map((provider) => (
                <option key={provider} value={provider}>
                  {provider}
                  {detectedProvider === provider ? ' (Detected)' : ''}
                </option>
              ))}
            </Select>
          </label>
          {recommendations.length > 1 && (
            <button
              type="button"
              onClick={onExpandAll}
              className="cursor-pointer text-body-sm font-semibold text-primary hover:text-primary-hover"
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
          const dnsRecord = getSuggestedDnsRecord(rec.affectedCheck, checks, domain);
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
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-muted font-mono text-caption font-medium text-on-surface">
                    {index + 1}
                  </span>
                  <RecommendationSeverityBadge severity={rec.severity} />
                  <span className="shrink-0 rounded bg-surface-muted px-2 py-0.5 text-caption text-on-surface-subtle">
                    {humanizeEnum(rec.affectedCheck)}
                  </span>
                  {recheckMeta && (
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-caption font-semibold ${recheckMeta.badgeClass}`}
                    >
                      {recheckMeta.badgeLabel}
                    </span>
                  )}
                  <span className="truncate text-body font-semibold text-on-surface">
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
                  <p className="flex-1 text-body leading-[22px] text-on-surface-subtle">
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

                {rowActions?.(rec.affectedCheck)}

                {recheckErr && (
                  <div
                    role="alert"
                    className="rounded-lg border border-error/30 bg-error-container px-3 py-2 text-caption text-on-error-container"
                  >
                    {recheckErr}
                  </div>
                )}

                {recheck && recheckMeta && (
                  <div
                    role="status"
                    aria-live="polite"
                    className={`rounded-lg border px-3.5 py-2.5 text-caption ${recheckMeta.bannerClass}`}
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
                        <span className="text-body-sm font-semibold text-on-surface">
                          Add or update {dnsRecord.recordType} record
                          {providerTitle}
                        </span>
                        <p className="text-caption text-on-surface-muted">{dnsHostGuide.steps}</p>
                      </div>
                      <CopyTextButton
                        text={dnsRecord.value}
                        label={`Copy ${dnsRecord.recordType} record value`}
                        buttonText="Copy value"
                      />
                    </div>
                    <details className="group px-4 py-2.5 print:open">
                      <summary className="cursor-pointer text-caption font-semibold text-primary">
                        Show technical details
                      </summary>
                    <div className="mt-2 divide-y divide-outline-subtle">
                      <div className="grid grid-cols-12 items-center gap-4 px-4 py-2.5">
                        <span className="col-span-4 text-caption font-semibold uppercase tracking-[0.3px] text-on-surface-muted sm:col-span-2">
                          Type
                        </span>
                        <code className="col-span-8 font-mono text-caption text-on-surface sm:col-span-10">
                          {dnsRecord.recordType}
                        </code>
                      </div>
                      <div className="grid grid-cols-12 items-center gap-4 px-4 py-2.5">
                        <span className="col-span-4 text-caption font-semibold uppercase tracking-[0.3px] text-on-surface-muted sm:col-span-2">
                          Host / Name
                        </span>
                        <code className="col-span-8 font-mono text-caption text-on-surface sm:col-span-10">
                          {dnsRecord.host}
                        </code>
                      </div>
                      <div className="grid grid-cols-12 items-center gap-4 px-4 py-2.5">
                        <span className="col-span-4 text-caption font-semibold uppercase tracking-[0.3px] text-on-surface-muted sm:col-span-2">
                          Current
                        </span>
                        <code className="col-span-8 break-all font-mono text-caption text-on-surface-muted sm:col-span-10">
                          {dnsRecord.currentValue ?? 'None published'}
                        </code>
                      </div>
                      <div className="grid grid-cols-12 items-center gap-4 px-4 py-2.5">
                        <span className="col-span-4 text-caption font-semibold uppercase tracking-[0.3px] text-on-surface-muted sm:col-span-2">
                          New Value
                        </span>
                        <code className="col-span-8 break-all font-mono text-caption text-on-surface sm:col-span-10">
                          {dnsRecord.value}
                        </code>
                      </div>
                      {dnsRecord.ttl && (
                        <div className="grid grid-cols-12 items-center gap-4 px-4 py-2.5">
                          <span className="col-span-4 text-caption font-semibold uppercase tracking-[0.3px] text-on-surface-muted sm:col-span-2">
                            TTL
                          </span>
                          <code className="col-span-8 font-mono text-caption text-on-surface sm:col-span-10">
                            {dnsRecord.ttl}
                          </code>
                        </div>
                      )}
                    </div>
                    </details>
                  </div>
                )}

                {needsProviderValue && (
                  <p className="rounded-lg border border-warn/30 bg-warn-container px-4 py-3 text-caption text-on-warn-container">
                    The exact setting depends on your email provider, so we can’t
                    give you a one-size-fits-all value. Find this setting in your
                    email provider’s admin area, or send this page to your
                    developer — they’ll know where to look.
                  </p>
                )}

                <div className="flex items-start gap-2.5 rounded-lg bg-primary-container px-4 py-3 text-on-primary-container">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <p className="text-body-sm leading-[18px]">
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

