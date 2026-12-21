'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { PendingFixesBanner } from '@/features/pro/components/fix-proposals';
import { DnsHelpSection } from '@/features/pro/components/done-for-you-help-cta';

/**
 * "How do you want this fixed?" for one domain: apply it yourself through
 * Cloudflare, ask our team to propose a fix, and approve anything we proposed.
 * Nothing changes DNS from here without an owner/admin approving the exact diff.
 */
export function DnsFixPanel({
  workspaceId,
  domainId,
  canManage,
  canRequest,
}: Readonly<{
  workspaceId: string;
  domainId: string;
  /** Owner/admin: may connect Cloudflare and approve proposals. */
  canManage: boolean;
  /** May ask the team for help. */
  canRequest: boolean;
}>) {
  const [helpOpen, setHelpOpen] = useState(false);
  return (
    <div className="space-y-3" data-testid="dns-fix-panel">
      <PendingFixesBanner
        workspaceId={workspaceId}
        canDecide={canManage}
        domainId={domainId}
      />
      <Card>
        <h2 className="text-h3 font-semibold">Fix this domain</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          {canManage && (
            <Link
              href={`/dashboard/cloudflare?domainId=${encodeURIComponent(domainId)}`}
              className="inline-flex h-9 items-center rounded-md bg-primary px-3 text-body-sm font-medium text-on-primary"
            >
              Fix with Cloudflare
            </Link>
          )}
          {canRequest && (
            <Button
              size="sm"
              variant="secondary"
              aria-expanded={helpOpen}
              onClick={() => setHelpOpen((v) => !v)}
            >
              Request team help
            </Button>
          )}
        </div>
        <p className="mt-2 text-caption text-on-surface-muted">
          Use Cloudflare to apply a reviewed change yourself, or ask our team to
          propose one (a Done for You service). You approve the exact before/after before anything
          changes.
        </p>
      </Card>
      {helpOpen && canRequest && (
        <DnsHelpSection workspaceId={workspaceId} domainId={domainId} />
      )}
    </div>
  );
}
