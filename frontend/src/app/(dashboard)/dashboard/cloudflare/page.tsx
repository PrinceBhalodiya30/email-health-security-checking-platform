'use client';

import { PageHeader } from '@/components/ui/page-header';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Select } from '@/components/ui/field';
import { SkeletonRows } from '@/components/ui/skeleton';
import { CloudflareSetupSteps } from '@/features/pro/components/cloudflare-setup-steps';
import { CloudflareCard } from '@/features/pro/components/domain-pro-panels';
import {
  FixProposalsCard,
  PendingFixesBanner,
} from '@/features/pro/components/fix-proposals';
import { DnsHelpSection } from '@/features/pro/components/done-for-you-help-cta';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { apiRequest } from '@/lib/api/client';

interface DomainRow {
  id: string;
  name: string;
  isVerified: boolean;
}

const OAUTH_NOTICE = {
  connected: ['success', 'Cloudflare connected. Now pick your website from the list.'],
  denied: ['warning', 'Cloudflare sign-in was cancelled, so nothing was connected.'],
  error: ['error', 'We could not complete the Cloudflare sign-in. Please try again.'],
} as const;

const OAUTH_ERROR_REASON: Record<string, string> = {
  invalid_scope:
    "We couldn't finish connecting to Cloudflare. Please try again, or contact support if it keeps happening.",
  session_expired:
    'Your session expired while signing in with Cloudflare. Please sign in and try connecting again.',
  no_zones:
    'You signed in to Cloudflare, but we couldn’t find any websites in that account. Check you used the right Cloudflare account.',
  oauth_rejected:
    'Cloudflare didn’t accept the sign-in. Please try connecting again.',
  oauth_unavailable:
    'We couldn’t reach Cloudflare to finish signing in. Please try again shortly.',
  invalid_state:
    'The Cloudflare sign-in session expired or did not match your account. Please try again.',
  missing_code:
    'Cloudflare did not return a sign-in code. Please try connecting again.',
};

export default function CloudflarePage() {
  return (
    <Suspense fallback={<SkeletonRows rows={1} label="Loading" />}>
      <CloudflarePageContent />
    </Suspense>
  );
}

function CloudflarePageContent() {
  const { activeWorkspace, canManageWorkspace, isLoading } =
    useActiveWorkspace();
  const params = useSearchParams();
  const [selected, setSelected] = useState(params.get('domainId') ?? '');
  const oauth = params.get('oauth');
  const reason = params.get('reason');
  const notice =
    oauth && oauth in OAUTH_NOTICE
      ? ([
          OAUTH_NOTICE[oauth as keyof typeof OAUTH_NOTICE][0],
          oauth === 'error' && reason && reason in OAUTH_ERROR_REASON
            ? OAUTH_ERROR_REASON[reason]
            : OAUTH_NOTICE[oauth as keyof typeof OAUTH_NOTICE][1],
        ] as const)
      : null;

  const domains = useQuery({
    queryKey: ['cloudflare-page-domains', activeWorkspace?.id],
    enabled: Boolean(activeWorkspace),
    queryFn: () =>
      apiRequest<{ items: DomainRow[] }>('/domains?page=1&limit=100'),
  });
  const verified = (domains.data?.items ?? []).filter((d) => d.isVerified);
  const domainId =
    (verified.some((d) => d.id === selected) ? selected : '') ||
    verified[0]?.id ||
    '';


  return (
    <div className="space-y-6" data-testid="cloudflare-page">
      <PageHeader
        title="Cloudflare"
        description="If your domain is managed at Cloudflare, connect it once and we can make email-security fixes for you in one click. You see every change first, and you can undo it."
        breadcrumbs={[
          { label: 'Domains', href: '/dashboard/domains' },
          { label: 'Cloudflare' },
        ]}
      />

      <Card>
        <details>
        <summary className="cursor-pointer text-body font-semibold text-on-surface">
          How it stays safe
        </summary>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-body-sm text-on-surface-muted">
          <li>Your Cloudflare credentials are encrypted and never shown again.</li>
          <li>We only make changes to domains you’ve confirmed you own.</li>
          <li>
            You always see what will change first, and nothing else is touched.
            Our team can suggest a change, but it only happens after you
            approve it.
          </li>
          <li>Every change is recorded, and you can undo it.</li>
        </ul>
        <p className="mt-2 text-caption text-on-surface-muted">
          Prefer an API token? Create one in Cloudflare with the{' '}
          <strong>Zone → DNS → Edit</strong> permission for your website.
        </p>
        </details>
      </Card>

      {notice && (
        <Alert variant={notice[0]}>
          {notice[1]}
        </Alert>
      )}

      {isLoading && (
        <SkeletonRows rows={1} label="Loading" />
      )}

      {!isLoading && !canManageWorkspace && (
        <Card>
          <p role="note" className="text-body-sm text-on-surface-muted">
            Only workspace owners and admins can connect Cloudflare or make
            changes to your domain settings. Ask an owner or admin to do this.
          </p>
        </Card>
      )}

      {canManageWorkspace && activeWorkspace && (
        <>
          <Card>
            {domains.isLoading && (
              <SkeletonRows rows={1} label="Loading your domains" />
            )}
            {domains.isError && (
              <Alert variant="error">
                Could not load your domains.{' '}
                <Button size="sm" variant="secondary" onClick={() => void domains.refetch()}>
                  Try again
                </Button>
              </Alert>
            )}
            {!domains.isLoading && !domains.isError && (
            <Field label="Domain">
              <Select
                value={domainId}
                onChange={(e) => setSelected(e.target.value)}
              >
                {verified.length === 0 && (
                  <option value="">No confirmed domains yet</option>
                )}
                {verified.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            </Field>
            )}
            {domains.data && verified.length === 0 && (
              <p className="mt-2 text-caption text-on-surface-muted">
                Confirm you own a domain first. We only change settings for
                domains you’ve confirmed.{' '}
                <Link className="font-semibold text-primary underline" href="/dashboard/domains">
                  Go to your domains
                </Link>
                . Prefer not to do it yourself?{' '}
                <Link className="font-semibold text-primary underline" href="/dashboard/orders">
                  Have us do it for you
                </Link>
                .
              </p>
            )}
          </Card>

          <PendingFixesBanner
            workspaceId={activeWorkspace.id}
            canDecide={canManageWorkspace}
          />

          {domainId && <CloudflareSetupSteps domainId={domainId} />}

          {domainId && (
            <CloudflareCard
              workspaceId={activeWorkspace.id}
              domainId={domainId}
              canManage={canManageWorkspace}
            />
          )}

          {domainId && (
            <DnsHelpSection
              workspaceId={activeWorkspace.id}
              domainId={domainId}
            />
          )}
          <FixProposalsCard
            workspaceId={activeWorkspace.id}
            canDecide={canManageWorkspace}
            hideProposed
          />
        </>
      )}
    </div>
  );
}
