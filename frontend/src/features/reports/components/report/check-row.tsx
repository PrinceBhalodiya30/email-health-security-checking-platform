'use client';

import { StatusBadge } from '@/components/ui/badge';
import {
mapCheckEvidence
} from '@/features/reports/utils/check-evidence-mapper';
import { CHECK_METADATA_BY_TYPE } from '@/lib/constants/checks';
import {
PublicScanCheck,
RecheckCheckResult
} from '@/types/public-scan';
import {
Info
} from 'lucide-react';
import { useState } from 'react';
import { AccordionChevron,CopyTextButton,DKIM_UNASSESSED_DETAIL,DKIM_UNASSESSED_MESSAGE,LOOKALIKE_NEXT_STEP,formatCheckScore,getCheckScoreColorClass,getEvidenceHighlightClass } from './report-shared';

export function CheckEvidenceList({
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
        <p className="overflow-x-auto rounded-lg bg-surface p-3 font-mono text-caption text-on-surface">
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
              <dt className="shrink-0 text-body-sm text-on-surface-muted sm:w-48">{row.label}</dt>
              <dd className="flex min-w-0 flex-1 items-center justify-end gap-2">
                <span
                  className={`min-w-0 flex-1 break-words text-body-sm sm:text-right ${getEvidenceHighlightClass(
                    row.highlight,
                  )} ${row.monospace ? 'overflow-x-auto font-mono text-caption' : ''}`}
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

export function CheckRow({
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
            <span className="text-body font-semibold text-on-surface">
              {meta?.label ?? check.checkType}
            </span>
            <StatusBadge status={check.status} />
          </div>
          <p className="line-clamp-2 break-words text-body-sm text-on-surface-muted">
            {summaryText}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <span
            className={`font-mono text-caption font-medium tabular-nums ${getCheckScoreColorClass(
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
              <p className="text-body-sm text-on-surface-subtle">{meta.description}</p>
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
                className={`cursor-pointer rounded-full px-3 py-1 text-caption font-semibold transition-colors ${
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
                className={`cursor-pointer rounded-full px-3 py-1 text-caption font-semibold transition-colors ${
                  activeTab === 'raw'
                    ? 'bg-surface text-on-surface shadow-sm'
                    : 'text-on-surface-muted hover:text-on-surface'
                }`}
              >
                Technical details
              </button>
            </div>
          </div>
        )}

        {!hasRawEvidence && meta?.description && (
          <p className="text-body-sm text-on-surface-subtle">{meta.description}</p>
        )}

        {activeTab === 'raw' && hasRawEvidence ? (
          <pre className="max-h-72 overflow-x-auto rounded-lg border border-outline-subtle bg-surface p-3.5 font-mono text-caption text-on-surface print:hidden">
            {JSON.stringify(check.evidenceSummary, null, 2)}
          </pre>
        ) : (
          <div className="flex flex-col gap-3">
            {isLookalikeInfo && (
              <p className="border-l-2 border-outline pl-3 text-body-sm text-on-surface-subtle">
                {LOOKALIKE_NEXT_STEP}
              </p>
            )}

            <CheckEvidenceList evidenceRows={evidenceRows} observedValue={check.observedValue} />

            {check.scoreReason && (
              <p className="text-caption text-on-surface-muted">
                <span className="font-semibold text-on-surface-subtle">Scoring:</span>{' '}
                {check.scoreReason}
              </p>
            )}

            {check.status !== 'PASS' &&
              (check.expectedCondition || unconfirmedNotes.length > 0) && (
                <div className="grid grid-cols-1 gap-3 pt-1 md:grid-cols-2">
                  {check.expectedCondition && (
                    <div className="flex flex-col gap-1 rounded-lg border border-outline-subtle bg-surface p-3.5">
                      <h3 className="text-caption font-semibold uppercase tracking-[0.3px] text-on-surface">
                        What good looks like
                      </h3>
                      <p className="break-words text-body-sm text-on-surface-subtle">
                        {check.expectedCondition}
                      </p>
                    </div>
                  )}

                  {unconfirmedNotes.length > 0 && (
                    <div className="flex flex-col gap-1 rounded-lg border border-outline-subtle bg-surface p-3.5">
                      <h3 className="text-caption font-semibold uppercase tracking-[0.3px] text-on-surface">
                        What we couldn&apos;t confirm
                      </h3>
                      <ul className="space-y-1 text-body-sm text-on-surface-subtle">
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
      badgeLabel: 'Got worse',
      bannerClass: 'border-error/30 bg-error-container text-on-error-container',
      bannerTitle: 'Got worse since the scan.',
    };
  }
  return {
    badgeClass: 'bg-surface-muted text-on-surface-muted',
    badgeLabel: 'Unknown',
    bannerClass: 'border-outline bg-surface-subtle text-on-surface-subtle',
    bannerTitle: 'We couldn’t check right now — try Check again in a minute.',
  };
}

export function formatScoreDeltaLabel(scoreDelta: number | null): string {
  if (scoreDelta === null || scoreDelta === 0) return '';
  return scoreDelta > 0 ? `, +${scoreDelta}` : `, ${scoreDelta}`;
}

