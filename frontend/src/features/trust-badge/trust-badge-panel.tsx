'use client';

import { BadgeCheck, Check, Copy, ExternalLink } from 'lucide-react';
import { useId, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { SkeletonRows } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { ApiError } from '@/lib/api/client';
import { type TrustBadgeState, useSetTrustBadge, useTrustBadges } from './use-trust-badges';

function freshnessNote(state: TrustBadgeState): string {
  const p = state.preview;
  if (!p) return 'No completed scan yet. The badge shows "unavailable" until a scan finishes successfully.';
  if (p.freshness === 'current') return `Showing the latest scan (${p.scannedAt.slice(0, 10)}).`;
  if (p.freshness === 'aging') {
    return `Your last successful scan is over ${state.policy.currentMaxDays} days old, so the badge is marked "may be outdated". Run a new scan to refresh it.`;
  }
  return `Your last successful scan is over ${state.policy.agingMaxDays} days old, so the grade is hidden ("Not recently verified"). Run a new scan to restore it.`;
}

function CopyEmbed({ html }: Readonly<{ html: string }>) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const embedId = useId();
  return (
    <div className="space-y-2">
      <label className="text-body-sm font-semibold text-on-surface" htmlFor={embedId}>
        HTML embed code
      </label>
      <textarea
        id={embedId}
        readOnly
        value={html}
        rows={4}
        className="block w-full rounded-lg border border-outline bg-surface-subtle p-3 font-mono text-body-sm text-on-surface"
        onFocus={(e) => e.currentTarget.select()}
      />
      <div className="flex items-center gap-3">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            void navigator.clipboard
              ?.writeText(html)
              .then(() => {
                setFailed(false);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              })
              .catch(() => setFailed(true));
          }}
        >
          {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy embed code'}
        </Button>
        {failed && <span className="text-caption text-error">Copy was blocked. Select the code and copy it manually.</span>}
      </div>
    </div>
  );
}

function ShopifyInstructions() {
  return (
    <details className="rounded-lg border border-outline-subtle p-3 text-body-sm">
      <summary className="cursor-pointer font-semibold text-on-surface">How to add it to your Shopify footer</summary>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-on-surface-subtle">
        <li>In Shopify admin, go to Online Store → Themes.</li>
        <li>Next to your live theme choose ⋯ → Edit code (or use Customize and add a &quot;Custom Liquid&quot; block to the footer).</li>
        <li>
          Open <span className="font-mono">sections/footer.liquid</span> and paste the embed code where you want the badge to appear, or paste it
          into the Custom Liquid block.
        </li>
        <li>Save, then reload your store. The badge updates itself after each successful scan, so you never need to edit it again.</li>
      </ol>
      <p className="mt-2 text-on-surface-muted">
        This works on any website that allows HTML, not only Shopify. No Shopify app or API connection is needed.
      </p>
    </details>
  );
}

function BadgeCard({ state, canEdit }: Readonly<{ state: TrustBadgeState; canEdit: boolean }>) {
  const setBadge = useSetTrustBadge();
  const { showToast } = useToast();

  function toggle(enabled: boolean) {
    setBadge.mutate(
      { domainId: state.domainId, enabled },
      {
        onSuccess: () => showToast(enabled ? 'Public badge enabled.' : 'Public badge disabled.', 'success'),
        onError: (e) => showToast(e instanceof ApiError ? e.message : 'Could not update the badge.', 'error'),
      },
    );
  }

  return (
    <Card className="space-y-4" data-testid={`badge-card-${state.domain}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="break-all font-mono text-h3 font-semibold text-on-surface">{state.domain}</h2>
          <p className="text-body-sm text-on-surface-muted">
            {state.enabled ? 'Public badge is ON: anyone with the link can see it.' : 'Public badge is OFF: nothing is shown publicly.'}
          </p>
        </div>
        <Button
          variant={state.enabled ? 'secondary' : 'primary'}
          loading={setBadge.isPending}
          disabled={!canEdit || (!state.enabled && !state.eligible)}
          onClick={() => toggle(!state.enabled)}
        >
          {state.enabled ? 'Disable badge' : 'Enable badge'}
        </Button>
      </div>

      {!state.eligible && (
        <Alert variant="warning">{state.ineligibleReason ?? 'Verify ownership of this domain to publish a badge.'}</Alert>
      )}
      {!canEdit && <Alert variant="info">Your role in this workspace can view badges but not change them.</Alert>}

      {state.enabled && state.publicId && state.imageUrl && state.embedHtml && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element -- remote SVG badge served by the API */}
            <img
              src={`${state.imageUrl}?v=${encodeURIComponent(state.preview?.scannedAt ?? 'none')}`}
              alt={`Trust badge preview for ${state.domain}`}
              width={220}
              height={64}
            />
            {state.landingUrl && (
              <a
                href={state.landingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-body-sm text-primary hover:underline"
              >
                Open public page <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            )}
          </div>
          <p className="text-body-sm text-on-surface-subtle">{freshnessNote(state)}</p>
          <CopyEmbed html={state.embedHtml} />
          <ShopifyInstructions />
        </div>
      )}
      {state.enabled === false && state.eligible && (
        <p className="text-body-sm text-on-surface-muted">
          Optional: show shoppers that order and support emails from your domain are protected against fake or spoofed emails. Only your domain,
          grade, score, and latest scan date are shown publicly — nothing about your account, findings, or emails is shared.
        </p>
      )}
    </Card>
  );
}

export function TrustBadgePanel() {
  const { data, isLoading, error } = useTrustBadges();
  const { canEdit } = useActiveWorkspace();

  if (isLoading) return <SkeletonRows rows={3} label="Loading badges" />;
  if (error) return <Alert variant="error">Could not load your trust badges. Please try again.</Alert>;
  if (!data || data.length === 0) {
    return (
      <EmptyState
        icon={BadgeCheck}
        title="No domains yet"
        description="Add and verify a domain, run a scan, then come back to publish a Store Trust Badge."
      />
    );
  }
  return (
    <div className="space-y-4">
      <Alert variant="info" title="Best for verified stores with an A or B grade">
        It reassures shoppers that emails from your domain are checked for spoofing protection. Only verified domains can publish a badge. It
        shows your latest complete scan: after 30 days it is marked &quot;may be outdated&quot;, and after 90 days the grade is hidden until you
        scan again.
      </Alert>
      {data.map((state) => (
        <BadgeCard key={state.domainId} state={state} canEdit={canEdit} />
      ))}
    </div>
  );
}
