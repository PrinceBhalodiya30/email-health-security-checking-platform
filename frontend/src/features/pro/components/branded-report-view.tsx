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
  PASS: 'bg-green-100 text-green-800',
  WARN: 'bg-amber-100 text-amber-800',
  FAIL: 'bg-red-100 text-red-800',
  INFO: 'bg-blue-100 text-blue-800',
  NOT_ASSESSED: 'bg-gray-100 text-gray-700',
};

const HEX = /^#[0-9A-Fa-f]{6}$/;

export function BrandedReportView({ token }: Readonly<{ token: string }>) {
  const query = useQuery({
    queryKey: ['branded-report', token],
    retry: false,
    queryFn: () => fetchPublicReport(token),
  });

  if (query.isLoading) {
    return <p className="py-24 text-center text-[14px]">Loading report…</p>;
  }
  if (query.error || !query.data) {
    const status = query.error instanceof ApiError ? query.error.statusCode : 0;
    return (
      <div
        className="mx-auto max-w-xl px-4 py-24 text-center"
        data-testid="branded-report-unavailable"
      >
        <h1 className="text-[20px] font-semibold">Report unavailable</h1>
        <p className="mt-2 text-[14px] text-gray-600">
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
            <p className="text-[14px] font-semibold">{branding.companyName}</p>
          )}
          <h1 className="text-[20px] font-bold">
            Email security report: {domain}
          </h1>
        </div>
      </header>

      {latest ? (
        <>
          <section className="mt-6 flex items-end gap-6">
            <div>
              <p className="text-[13px] text-gray-600">Score</p>
              <p className="text-[44px] font-bold leading-none" style={{ color: accent }}>
                {latest.score ?? '—'}
                <span className="text-[16px] text-gray-500">/100</span>
              </p>
            </div>
            <div>
              <p className="text-[13px] text-gray-600">Grade</p>
              <p className="text-[28px] font-semibold">{latest.grade ?? '—'}</p>
            </div>
            <p className="ml-auto text-[12px] text-gray-500">
              Last scanned{' '}
              {latest.scannedAt
                ? new Date(latest.scannedAt).toLocaleDateString()
                : 'unknown'}
            </p>
          </section>

          <section className="mt-6">
            <h2 className="text-[16px] font-semibold">Checks</h2>
            <ul className="mt-2 divide-y rounded-lg border">
              {latest.checks.map((c) => (
                <li key={c.type} className="flex items-start gap-3 p-3 text-[13px]">
                  <span
                    className={`shrink-0 rounded px-2 py-0.5 text-[11px] font-semibold ${STATUS_CLASS[c.status]}`}
                  >
                    {STATUS_LABEL[c.status]}
                  </span>
                  <div>
                    <p className="font-medium">{c.type.replace(/_/g, ' ')}</p>
                    {c.summary && <p className="text-gray-600">{c.summary}</p>}
                  </div>
                </li>
              ))}
            </ul>
          </section>

          {history.length > 1 && (
            <section className="mt-6">
              <h2 className="text-[16px] font-semibold">Score history</h2>
              <table className="mt-2 w-full text-[13px]">
                <thead>
                  <tr className="text-left text-gray-500">
                    <th className="py-1">Date</th>
                    <th>Score</th>
                    <th>Grade</th>
                  </tr>
                </thead>
                <tbody>
                  {[...history].reverse().map((h) => (
                    <tr key={`${h.scannedAt}-${h.score}`} className="border-t">
                      <td className="py-1">
                        {h.scannedAt ? new Date(h.scannedAt).toLocaleDateString() : '—'}
                      </td>
                      <td>{h.score ?? '—'}</td>
                      <td>{h.grade ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </>
      ) : (
        <p className="mt-8 text-[14px] text-gray-600">
          No completed scan is available for this domain yet.
        </p>
      )}

      {branding.reportFooter && (
        <footer className="mt-10 whitespace-pre-line border-t pt-4 text-[12px] text-gray-600">
          {branding.reportFooter}
        </footer>
      )}
    </div>
  );
}
