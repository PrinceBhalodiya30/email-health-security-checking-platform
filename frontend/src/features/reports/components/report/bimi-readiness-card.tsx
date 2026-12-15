import { AlertTriangle, CheckCircle2, CircleSlash, Info, XCircle } from 'lucide-react';
import { Card } from '@/components/ui/card';
import type { PublicScanCheck } from '@/types/public-scan';

type SubStatus = 'PASS' | 'WARNING' | 'FAIL' | 'NOT_ASSESSED';
interface SubCheck {
  id: string;
  label: string;
  status: SubStatus;
  detail: string;
}

const STATUS_META: Record<SubStatus, { label: string; className: string; Icon: typeof Info }> = {
  PASS: { label: 'Pass', className: 'text-on-pass-container bg-pass-container', Icon: CheckCircle2 },
  WARNING: { label: 'Attention', className: 'text-on-warn-container bg-warn-container', Icon: AlertTriangle },
  FAIL: { label: 'Issue', className: 'text-on-error-container bg-error-container', Icon: XCircle },
  NOT_ASSESSED: { label: 'Not assessed', className: 'text-on-surface-subtle bg-surface-muted', Icon: CircleSlash },
};

const READINESS_TEXT: Record<string, string> = {
  not_published: 'No BIMI record is published (BIMI is optional).',
  declined: 'This domain publishes a BIMI record that declines BIMI.',
  issues_found: 'BIMI is published, but some items need attention.',
  no_issues_found: 'No issues found in the BIMI checks we can perform.',
  not_assessed: 'BIMI could not be assessed this time.',
};

function parseSubChecks(value: unknown): SubCheck[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): SubCheck[] => {
    if (!item || typeof item !== 'object') return [];
    const r = item as Record<string, unknown>;
    const status = r.status;
    if (
      typeof r.id !== 'string' ||
      typeof r.label !== 'string' ||
      typeof r.detail !== 'string' ||
      (status !== 'PASS' && status !== 'WARNING' && status !== 'FAIL' && status !== 'NOT_ASSESSED')
    ) {
      return [];
    }
    return [{ id: r.id, label: r.label, detail: r.detail, status }];
  });
}

function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * BIMI readiness is INFORMATIONAL: it is shown beside the scored checks but is
 * never part of the score, the pass/attention counts or the fix list.
 * Renders nothing for scans made before BIMI existed.
 */
export function BimiReadinessCard({ check }: Readonly<{ check: PublicScanCheck | undefined }>) {
  if (!check) return null;
  const ev = check.evidenceSummary ?? {};
  const subChecks = parseSubChecks(ev.subChecks);
  const readiness = typeof ev.readiness === 'string' ? ev.readiness : 'not_assessed';
  const limitations = asStrings(ev.limitations);
  const record = ev.record && typeof ev.record === 'object' ? (ev.record as Record<string, unknown>) : null;
  const logoUrl = typeof record?.logoUrl === 'string' ? record.logoUrl : null;
  const authorityUrl = typeof record?.authorityUrl === 'string' ? record.authorityUrl : null;

  return (
    <Card className="space-y-4" data-testid="bimi-readiness-card" aria-labelledby="bimi-heading">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="bimi-heading" className="text-h3 font-semibold text-on-surface">
            BIMI readiness
          </h2>
          <span className="rounded-full bg-info-container px-2 py-0.5 text-caption font-semibold text-on-info-container">
            Informational
          </span>
        </div>
        <p className="text-body-sm text-on-surface-subtle">
          BIMI lets supporting mailbox providers show your brand logo next to your emails. It is optional and{' '}
          <strong>does not affect your score or grade</strong>.
        </p>
        <p className="text-body-sm font-medium text-on-surface">{READINESS_TEXT[readiness] ?? READINESS_TEXT.not_assessed}</p>
      </div>

      {subChecks.length > 0 && (
        <ul className="divide-y divide-outline-subtle rounded-lg border border-outline-subtle">
          {subChecks.map((s) => {
            const meta = STATUS_META[s.status];
            return (
              <li key={s.id} className="flex flex-col gap-1 p-3 sm:flex-row sm:items-start sm:gap-4">
                <div className="flex shrink-0 items-center gap-2 sm:w-56">
                  <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption font-semibold ${meta.className}`}>
                    <meta.Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    {meta.label}
                  </span>
                  <span className="text-body-sm font-semibold text-on-surface">{s.label}</span>
                </div>
                <p className="text-body-sm text-on-surface-subtle">{s.detail}</p>
              </li>
            );
          })}
        </ul>
      )}

      {(logoUrl || authorityUrl) && (
        <dl className="space-y-1 text-body-sm">
          {logoUrl && (
            <div className="flex flex-wrap gap-2">
              <dt className="font-semibold text-on-surface">Logo URL:</dt>
              <dd className="break-all font-mono text-on-surface-subtle">{logoUrl}</dd>
            </div>
          )}
          {authorityUrl && (
            <div className="flex flex-wrap gap-2">
              <dt className="font-semibold text-on-surface">Certificate URL:</dt>
              <dd className="break-all font-mono text-on-surface-subtle">{authorityUrl}</dd>
            </div>
          )}
          <p className="text-caption text-on-surface-muted">Shown as text only; we do not load the logo into this page.</p>
        </dl>
      )}

      {limitations.length > 0 && (
        <details className="text-body-sm">
          <summary className="cursor-pointer font-semibold text-on-surface">What this check does not verify</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-on-surface-subtle">
            {limitations.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}
