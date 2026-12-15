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
        <p className="text-caption font-semibold uppercase tracking-wide text-on-surface-muted">Email security check</p>
        <h1 className="break-all font-mono text-[28px] font-bold text-on-surface">{data.domain}</h1>
      </div>
      <div className="flex items-center gap-5 rounded-xl border border-outline-subtle bg-surface p-5">
        <span
          aria-label={data.grade ? `Grade ${data.grade}` : 'Grade not shown'}
          className="flex h-20 w-20 items-center justify-center rounded-xl bg-primary text-[44px] font-bold text-on-primary"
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
        Based on an automated check of the domain&apos;s public email-security DNS records (SPF, DKIM, DMARC and related settings) by Sendora.
        It describes the domain&apos;s email configuration only; it is not a guarantee about the business or its products.
      </p>
      <Link href="/" className={getButtonClassName('primary', 'md')}>
        Check your own domain free
      </Link>
    </div>
  );
}
