'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Card } from '@/components/ui/card';
import {
  fetchHostedRecords,
  type HostedRecord,
} from '@/features/pro/api/pro.api';
import { CloudflareCard } from '@/features/pro/components/domain-pro-panels';
import {
  FixProposalsCard,
  RequestHelpCard,
} from '@/features/pro/components/fix-proposals';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { apiRequest } from '@/lib/api/client';

interface DomainRow {
  id: string;
  name: string;
  isVerified: boolean;
}

export default function CloudflarePage() {
  const { activeWorkspace, canManageWorkspace, isLoading } =
    useActiveWorkspace();
  const [selected, setSelected] = useState('');

  const domains = useQuery({
    queryKey: ['cloudflare-page-domains', activeWorkspace?.id],
    enabled: Boolean(activeWorkspace),
    queryFn: () =>
      apiRequest<{ items: DomainRow[] }>('/domains?page=1&limit=100'),
  });
  const verified = (domains.data?.items ?? []).filter((d) => d.isVerified);
  const domainId = selected || verified[0]?.id || '';

  const hosted = useQuery({
    queryKey: ['hosted-dns', domainId],
    enabled: Boolean(domainId),
    queryFn: () => fetchHostedRecords(domainId),
  });
  const has = (kind: HostedRecord['kind']) =>
    Boolean(hosted.data?.some((r) => r.kind === kind && r.active));

  return (
    <div className="mx-auto max-w-3xl space-y-4" data-testid="cloudflare-page">
      <div>
        <h1 className="text-[24px] font-bold text-on-surface sm:text-[28px]">
          Cloudflare
        </h1>
        <p className="mt-1 text-[14px] text-on-surface-subtle">
          Connect Cloudflare once, then apply SPF and DMARC fixes in one click.
        </p>
      </div>

      <Card>
        <h2 className="text-[15px] font-semibold text-on-surface">
          How it stays safe
        </h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-[13px] text-on-surface-muted">
          <li>Your API token is encrypted and never shown again.</li>
          <li>Only verified domains in this workspace can be changed.</li>
          <li>
            You see exactly which record changes first. Only that one record is
            touched, and nothing is ever deleted.
          </li>
          <li>Every applied change is recorded in the audit log.</li>
        </ul>
        <p className="mt-2 text-[12px] text-on-surface-muted">
          Create a Cloudflare API token with <strong>Zone → DNS → Edit</strong>{' '}
          permission for your zones.
        </p>
      </Card>

      {isLoading && (
        <p className="text-[13px] text-on-surface-muted">Loading…</p>
      )}

      {!isLoading && !canManageWorkspace && (
        <Card>
          <p role="note" className="text-[13px] text-on-surface-muted">
            Only workspace owners and admins can connect Cloudflare or change
            DNS.
          </p>
        </Card>
      )}

      {canManageWorkspace && activeWorkspace && (
        <>
          <Card>
            <label className="text-[13px] font-medium text-on-surface">
              Domain
              <select
                aria-label="Domain"
                className="mt-1 block w-full rounded-md border border-outline bg-surface px-3 py-2 text-[13px]"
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
              </select>
            </label>
            {domains.data && verified.length === 0 && (
              <p className="mt-2 text-[12px] text-on-surface-muted">
                Verify a domain first; DNS changes are limited to domains you
                have proven you own.
              </p>
            )}
          </Card>

          {domainId && (
            <CloudflareCard
              workspaceId={activeWorkspace.id}
              domainId={domainId}
              canManage={canManageWorkspace}
              hostedDmarc={has('DMARC')}
              hostedSpf={has('SPF')}
            />
          )}

          {domainId && (
            <RequestHelpCard
              workspaceId={activeWorkspace.id}
              domainId={domainId}
            />
          )}
          <FixProposalsCard
            workspaceId={activeWorkspace.id}
            canDecide={canManageWorkspace}
          />
        </>
      )}
    </div>
  );
}
