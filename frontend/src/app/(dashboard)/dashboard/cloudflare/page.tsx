'use client';

import { PageHeader } from '@/components/ui/page-header';
import { useQuery } from '@tanstack/react-query';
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
  connected: ['success', 'Cloudflare connected. Now choose the zone for your domain.'],
  denied: ['warning', 'Cloudflare sign-in was cancelled, so nothing was connected.'],
  error: ['error', 'We could not complete the Cloudflare sign-in. Please try again.'],
} as const;

const OAUTH_ERROR_REASON: Record<string, string> = {
  invalid_scope:
    'Cloudflare rejected the requested OAuth scopes (zone.read / dns.read / dns.write are not enabled on this Cloudflare OAuth app). Use an API Token instead, or enable those scopes in Cloudflare.',
  session_expired:
    'Your session expired while signing in with Cloudflare. Please sign in and try connecting again.',
  no_zones:
    'Cloudflare sign-in succeeded, but no DNS zones were returned for that account.',
  oauth_rejected:
    'Cloudflare rejected the OAuth authorization code. Please try connecting again.',
  oauth_unavailable:
    'Could not reach Cloudflare to complete sign-in. Please try again shortly.',
  invalid_state:
    'The Cloudflare sign-in session expired or did not match your account. Please try again.',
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
        description="Connect Cloudflare once, then apply SPF and DMARC fixes in one click."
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
          <li>Only verified domains in this workspace can be changed.</li>
          <li>
            You see exactly which record changes first. Only that one record is
            touched. Platform admins can only propose a change; it is applied
            after you approve it.
          </li>
          <li>Every applied change is recorded in the audit log.</li>
        </ul>
        <p className="mt-2 text-caption text-on-surface-muted">
          Prefer an API token? Create one with <strong>Zone → DNS → Edit</strong>{' '}
          permission for your zones.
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
            Only workspace owners and admins can connect Cloudflare or change
            DNS.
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
                  <option value="">No verified domains</option>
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
                Verify a domain first; DNS changes are limited to domains you
                have proven you own.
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
