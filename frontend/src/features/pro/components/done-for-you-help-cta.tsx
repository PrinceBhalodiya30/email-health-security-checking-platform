import Link from 'next/link';
import { Card } from '@/components/ui/card';
import { getButtonClassName } from '@/components/ui/button';
import { RequestHelpCard } from '@/features/pro/components/fix-proposals';
import { useHelpEligibility } from '@/features/pro/hooks-help-eligibility';

/** The help request form for a covered domain, otherwise the Done for You CTA. */
export function DnsHelpSection({
  workspaceId,
  domainId,
}: Readonly<{ workspaceId: string; domainId: string }>) {
  const { loading, eligible } = useHelpEligibility(domainId);
  if (loading) return null;
  return eligible ? (
    <RequestHelpCard workspaceId={workspaceId} domainId={domainId} />
  ) : (
    <DoneForYouHelpCta domainId={domainId} />
  );
}

/** Shown instead of "Request our help" when no paid Done for You job covers the domain. */
export function DoneForYouHelpCta({ domainId }: Readonly<{ domainId: string }>) {
  return (
    <Card data-testid="dfy-help-cta">
      <h2 className="text-h3 font-semibold">Want our team to do it?</h2>
      <p className="mt-1 text-body-sm text-on-surface-muted">
        Hands-on DNS help from our team is part of Done for You. You can still
        fix this domain yourself with Cloudflare, free.
      </p>
      <Link
        href={`/dashboard/orders/new?domainId=${encodeURIComponent(domainId)}`}
        className={getButtonClassName('primary', 'sm', 'mt-3')}
      >
        Get Done for You
      </Link>
    </Card>
  );
}
