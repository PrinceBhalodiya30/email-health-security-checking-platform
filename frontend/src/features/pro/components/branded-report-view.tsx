'use client';

import { useQuery } from '@tanstack/react-query';
import { ApiError } from '@/lib/api/client';
import { fetchPublicReport } from '@/features/pro/api/pro.api';
import type { PublicCheckStatus } from '@/features/pro/api/pro.api';

const STATUS_LABEL: Record<PublicCheckStatus, string> = {
  PASS: 'Pass',
  WARN: 'Warning',
  FAIL: 'Fail',
  INFO: 'Info',
  NOT_ASSESSED: 'Not assessed',
};
const STATUS_CLASS: Record<PublicCheckStatus, string> = {
  PASS: 'bg-pass-container text-on-pass-container',
  WARN: 'bg-warn-container text-on-warn-container',
  FAIL: 'bg-error-container text-on-error-container',
  INFO: 'bg-info-container text-on-info-container',
  NOT_ASSESSED: 'bg-unassessed-container text-on-unassessed-container',
};

const HEX = /^#[0-9A-Fa-f]{6}$/;

export function BrandedReportView({ token }: Readonly<{ token: string }>) {
  const query = useQuery({
    queryKey: ['branded-report', token],
    retry: false,
    queryFn: () => fetchPublicReport(token),
  });

  if (query.isLoading) {
    return <p className="py-24 text-center text-body">Loading report…</p>;
  }
  if (query.error || !query.data) {
    const status = query.error instanceof ApiError ? query.error.statusCode : 0;
    return (
      <div
        className="mx-auto max-w-xl px-4 py-24 text-center"
        data-testid="branded-report-unavailable"
      >
        <h1 className="text-h2 font-semibold">Report unavailable</h1>
        <p className="mt-2 text-body text-on-surface-muted">
          {status === 429
            ? 'Too many requests. Please try again in a moment.'
            : 'This report link is no longer available. Ask the sender for a new link.'}
        </p>
      </div>
    );
  }

  const { branding, domain, latest, history } = query.data;
  const accent =
    branding.brandColor && HEX.test(branding.brandColor)
      ? branding.brandColor
      : '#2563EB';
  const logo = branding.logoUrl?.startsWith('https://') ? branding.logoUrl : null;

  return (
    <div className="mx-auto max-w-3xl px-4 py-8" data-testid="branded-report">
      <header
        className="flex items-center gap-4 border-b-4 pb-4"
        style={{ borderColor: accent }}
      >
        {logo && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={logo}
            alt={branding.companyName ?? 'Company logo'}
            referrerPolicy="no-referrer"
            className="h-12 max-w-[180px] object-contain"
          />
        )}
        <div>
          {branding.companyName && (
            <p className="text-body font-semibold">{branding.companyName}</p>
          )}
          <h1 className="text-h2 font-bold">
            Email security report: {domain}
          </h1>
        </div>
      </header>

      {latest ? (
        <>
          <section className="mt-6 flex items-end gap-6">
            <div>
              <p className="text-body-sm text-on-surface-muted">Score</p>
              <p className="text-[44px] font-bold leading-none" style={{ color: accent }}>
                {latest.score ?? '—'}
                <span className="text-h3 text-on-surface-muted">/100</span>
              </p>
            </div>
            <div>
              <p className="text-body-sm text-on-surface-muted">Grade</p>
              <p className="text-[28px] font-semibold">{latest.grade ?? '—'}</p>
            </div>
            <p className="ml-auto text-caption text-on-surface-muted">
              Last scanned{' '}
              {latest.scannedAt
                ? new Date(latest.scannedAt).toLocaleDateString()
                : 'unknown'}
            </p>
          </section>

          <section className="mt-6">
            <h2 className="text-h3 font-semibold">Checks</h2>
            <ul className="mt-2 divide-y rounded-lg border">
              {latest.checks.map((c) => (
                <li key={c.type} className="flex items-start gap-3 p-3 text-body-sm">
                  <span
                    className={`shrink-0 rounded px-2 py-0.5 text-caption font-semibold ${STATUS_CLASS[c.status]}`}
                  >
                    {STATUS_LABEL[c.status]}
                  </span>
                  <div>
                    <p className="font-medium">{c.type.replace(/_/g, ' ')}</p>
                    {c.summary && <p className="text-on-surface-muted">{c.summary}</p>}
                  </div>
                </li>
              ))}
            </ul>
          </section>

          {history.length > 1 && (
            <section className="mt-6">
              <h2 className="text-h3 font-semibold">Score history</h2>
              <div className="mt-2 overflow-x-auto rounded-lg border border-outline-subtle">
                <table className="w-full min-w-[18rem] border-collapse text-left text-body-sm">
                  <caption className="sr-only">Domain score history</caption>
                  <thead>
                    <tr className="border-b border-outline-subtle bg-surface-subtle text-caption font-semibold uppercase tracking-wide text-on-surface-muted">
                      <th scope="col" className="px-4 py-2.5">Date</th>
                      <th scope="col" className="px-4 py-2.5 text-right">Score</th>
                      <th scope="col" className="px-4 py-2.5 text-right">Grade</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-subtle">
                    {[...history].reverse().map((h) => (
                      <tr key={`${h.scannedAt}-${h.score}`}>
                        <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">
                          {h.scannedAt ? new Date(h.scannedAt).toLocaleDateString() : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">{h.score ?? '—'}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold">{h.grade ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      ) : (
        <p className="mt-8 text-body text-on-surface-muted">
          No completed scan is available for this domain yet.
        </p>
      )}

      {branding.reportFooter && (
        <footer className="mt-10 whitespace-pre-line border-t border-outline-subtle pt-4 text-caption text-on-surface-muted">
          {branding.reportFooter}
        </footer>
      )}
    </div>
  );
}
