'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { getApiBaseUrl } from '@/lib/api/client';
import { SkeletonRows } from '@/components/ui/skeleton';
import { getButtonClassName } from '@/components/ui/button';

interface PublicBadge {
  domain: string;
  grade: string | null;
  score: number | null;
  scannedAt: string;
  freshness: 'current' | 'aging' | 'expired';
  ageDays: number;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;

const GRADE_COLOURS: Record<string, string> = {
  A: '#15803d',
  B: '#4d7c0f',
  C: '#a16207',
  D: '#c2410c',
  E: '#b91c1c',
  F: '#7f1d1d',
};
const MUTED_GRADE_COLOUR = '#6b7280';

function getGradeBadgeColor(badge: PublicBadge): string {
  if (badge.freshness !== 'current' || !badge.grade) return MUTED_GRADE_COLOUR;
  return GRADE_COLOURS[badge.grade] ?? MUTED_GRADE_COLOUR;
}

/** Public, unauthenticated fetch: no cookies, no credentials. 404 and invalid ids look identical. */
async function fetchBadge(badgeId: string): Promise<PublicBadge | null> {
  if (!ID_PATTERN.test(badgeId)) return null;
  const res = await fetch(`${getApiBaseUrl()}/public/badges/${encodeURIComponent(badgeId)}/badge.json`, {
    credentials: 'omit',
    headers: { Accept: 'application/json' },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('unavailable');
  return (await res.json()) as PublicBadge;
}

export function PublicTrustView({ badgeId }: Readonly<{ badgeId: string }>) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['public-badge', badgeId],
    queryFn: () => fetchBadge(badgeId),
    retry: false,
  });

  if (isLoading) return <SkeletonRows rows={3} label="Loading badge" />;
  if (isError) {
    return <p className="text-body text-on-surface-subtle">The badge could not be loaded right now. Please try again later.</p>;
  }
  if (!data) {
    return (
      <div className="space-y-3" data-testid="badge-unavailable">
        <h1 className="text-[28px] font-bold text-on-surface">This badge is not available</h1>
        <p className="text-body text-on-surface-subtle">
          The link may be wrong, or the site owner may have turned the badge off.
        </p>
      </div>
    );
  }

  const date = data.scannedAt.slice(0, 10);
  const note =
    data.freshness === 'current'
      ? 'This result is recent.'
      : data.freshness === 'aging'
        ? `This result is ${data.ageDays} days old and may be outdated.`
        : `The last successful scan was ${data.ageDays} days ago, so the grade is no longer shown.`;

  return (
    <div className="space-y-6" data-testid="badge-result">
      <div>
        <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">Verified store emails</p>
        <h1 className="break-all font-mono text-[28px] font-bold text-on-surface">{data.domain}</h1>
      </div>
      <div className="flex items-center gap-5 rounded-xl border border-outline-subtle bg-surface p-5">
        <span
          aria-label={data.grade ? `Grade ${data.grade}` : 'Grade not shown'}
          style={{ backgroundColor: getGradeBadgeColor(data) }}
          className="flex h-20 w-20 items-center justify-center rounded-xl text-[44px] font-bold text-white"
        >
          {data.grade ?? '?'}
        </span>
        <dl className="space-y-1 text-body">
          {data.score !== null && (
            <div>
              <dt className="inline text-on-surface-muted">Score: </dt>
              <dd className="inline font-semibold text-on-surface">{data.score}/100</dd>
            </div>
          )}
          <div>
            <dt className="inline text-on-surface-muted">Latest successful scan: </dt>
            <dd className="inline font-semibold text-on-surface">
              <time dateTime={data.scannedAt}>{date}</time>
            </dd>
          </div>
        </dl>
      </div>
      <p className="text-body text-on-surface-subtle">{note}</p>
      <p className="text-body-sm text-on-surface-muted">
        Sendora automatically checked this store&apos;s public email-security settings (SPF, DKIM, DMARC, and related records) to see how well
        order and support emails are protected against fake or spoofed senders. This reflects email configuration only — not a guarantee about
        the business or its products.
      </p>
      <Link href="/" className={getButtonClassName('primary', 'md')}>
        Check your own domain free
      </Link>
    </div>
  );
}
