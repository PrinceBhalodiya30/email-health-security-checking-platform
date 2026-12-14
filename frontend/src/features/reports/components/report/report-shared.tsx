'use client';

import {
CustomDkimSelectorResult
} from '@/types/public-scan';
import {
Check,
ChevronDown,
ChevronUp,
Copy
} from 'lucide-react';
import { useState } from 'react';

export const EXTRA_PROTECTION_CHECK_TYPES = new Set(['CAA', 'DNSSEC', 'MTA_STS', 'TLS_RPT']);

export const MAIN_FIX_CHECK_TYPES = new Set([
  'TLS_CERTIFICATE',
  'SPF',
  'DKIM',
  'DMARC',
  'MX',
  'DOMAIN_EXPIRY',
  'BLOCKLISTS',
  'FORGOTTEN_SERVICES',
]);

export const DKIM_UNASSESSED_MESSAGE =
  "We couldn't check DKIM automatically. Each email system uses its own name for its signature, and we didn't find a common one.";
export const DKIM_UNASSESSED_DETAIL =
  'Your email system or host can tell you the name. A test email will be able to check it for you.';
export const LOOKALIKE_NEXT_STEP =
  "We can't tell who owns these domains. If you don't own them, ask your registrar or a professional what to do. Similar domains are common and not always a threat.";
export const CUSTOM_DKIM_STATUSES = new Set<string>([
  'VALID',
  'INVALID_KEY',
  'REVOKED',
  'NOT_FOUND',
  'DNS_ERROR',
]);

export function isCustomDkimStatus(status: string): status is CustomDkimSelectorResult['status'] {
  return CUSTOM_DKIM_STATUSES.has(status);
}

export type CheckFilterTab = 'attention' | 'passed' | 'all';

export interface ReportFixItem {
  affectedCheck: string;
  title: string;
  severity: string;
  reason: string;
  suggestedAction: string;
  limitationsOrPrerequisites: string;
}

export function formatCheckScore(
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

export function getCheckScoreColorClass(status?: string): string {
  if (status === 'FAIL' || status === 'ERROR') return 'text-error';
  if (status === 'SKIPPED' || status === 'NOT_ASSESSED') {
    return 'text-on-surface-muted';
  }
  return 'text-on-surface';
}

export function getEvidenceHighlightClass(highlight?: 'error' | 'warn'): string {
  if (highlight === 'error') return 'font-bold text-error';
  if (highlight === 'warn') return 'font-semibold text-on-warn-container';
  return 'text-on-surface';
}

export async function copyTextSafely(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function CopyTextButton({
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
          <span role="alert" className="text-caption text-error">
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
        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-outline bg-surface px-2.5 py-1 text-caption font-semibold text-on-surface transition-colors hover:bg-surface-muted"
      >
        {copied ? (
          <Check className="h-3.5 w-3.5 text-pass" aria-hidden="true" />
        ) : (
          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        <span>{copied ? 'Copied' : buttonText}</span>
      </button>
      {copyError && (
        <span role="alert" className="text-caption text-error">
          {copyError}
        </span>
      )}
    </div>
  );
}

export function AccordionChevron({
  open,
  openLabel = 'Hide',
  closedLabel = 'Show',
}: Readonly<{ open: boolean; openLabel?: string; closedLabel?: string }>) {
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 text-caption font-semibold text-on-surface-muted print:hidden">
      <span>{open ? openLabel : closedLabel}</span>
      {open ? (
        <ChevronUp className="h-4 w-4" aria-hidden="true" />
      ) : (
        <ChevronDown className="h-4 w-4" aria-hidden="true" />
      )}
    </span>
  );
}

export function severityLabel(severity: string): string {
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

export function RecommendationSeverityBadge({ severity }: Readonly<{ severity: string }>) {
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
      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-caption font-semibold uppercase tracking-[0.3px] whitespace-nowrap ${container}`}
    >
      {label}
    </span>
  );
}

