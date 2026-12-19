'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { Input, Select } from '@/components/ui/field';
import { CloudflareCard } from '@/features/pro/components/cloudflare-card';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { apiRequest } from '@/lib/api/client';
import {
  createReportLink,
  disableHosted,
  fetchHostedRecords,
  fetchHostedServices,
  fetchReportLinks,
  revokeReportLink,
  saveHostedDmarc,
  saveHostedSpf,
} from '@/features/pro/api/pro.api';
import { DnsFixPanel } from '@/features/pro/components/dns-fix-panel';
import { FixProposalsCard } from '@/features/pro/components/fix-proposals';
import type { HostedRecord } from '@/features/pro/api/pro.api';

const errText = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message : fallback;

export function ReportLinksCard({
  domainId,
  canEdit,
}: Readonly<{ domainId: string; canEdit: boolean }>) {
  const qc = useQueryClient();
  const key = ['report-links', domainId];
  const [days, setDays] = useState(90);
  const [fresh, setFresh] = useState<string | null>(null);
  const links = useQuery({ queryKey: key, queryFn: () => fetchReportLinks(domainId) });
  const create = useMutation({
    mutationFn: () => createReportLink(domainId, days),
    onSuccess: async (r) => {
      setFresh(`${window.location.origin}${r.path}`);
      await qc.invalidateQueries({ queryKey: key });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => revokeReportLink(domainId, id),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  return (
    <Card data-testid="report-links-card">
      <h2 className="text-h3 font-semibold">Client report links</h2>
      <p className="mt-1 text-body-sm text-on-surface-muted">
        Public, read-only, branded reports for your client. Revoke any link at
        any time.
      </p>
      {canEdit && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className="text-body-sm">
            Expires in{' '}
            <Input
              type="number"
              min={1}
              max={365}
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="inline-block w-20 align-middle"
            />{' '}
            days
          </label>
          <Button size="sm" disabled={create.isPending} onClick={() => create.mutate()}>
            Create link
          </Button>
        </div>
      )}
      {fresh && (
        <p className="mt-3 break-all rounded bg-surface-subtle p-2 font-mono text-caption" role="status">
          {fresh}
          <span className="block text-on-surface-muted">
            Copy it now: it is shown only once.
          </span>
        </p>
      )}
      {create.error && (
        <Alert variant="error" className="mt-2">
          {errText(create.error, 'Could not create link.')}
        </Alert>
      )}
      <ul className="mt-3 space-y-2">
        {(links.data ?? []).map((l) => (
          <li key={l.id} className="flex items-center justify-between gap-3 text-body-sm">
            <span>
              {l.status} · created {new Date(l.createdAt).toLocaleDateString()}
              {l.expiresAt && ` · expires ${new Date(l.expiresAt).toLocaleDateString()}`}
              {l.lastViewedAt && ` · last viewed ${new Date(l.lastViewedAt).toLocaleDateString()}`}
            </span>
            {canEdit && l.status === 'ACTIVE' && (
              <Button size="sm" variant="secondary" disabled={revoke.isPending} onClick={() => revoke.mutate(l.id)}>
                Revoke
              </Button>
            )}
          </li>
        ))}
        {links.data?.length === 0 && (
          <li className="text-body-sm text-on-surface-muted">No links yet.</li>
        )}
      </ul>
    </Card>
  );
}

function SetupInstruction({ record }: Readonly<{ record: HostedRecord }>) {
  return (
    <div className="mt-2 rounded bg-surface-subtle p-3 text-caption">
      <p className="font-semibold">
        Add this {record.setup.type} record at your DNS provider:
      </p>
      <p className="mt-1 break-all font-mono">
        {record.setup.type} · {record.setup.host} → {record.setup.value}
      </p>
      <p className="mt-1 text-on-surface-muted">
        Currently served: <span className="font-mono">{record.renderedValue}</span>{' '}
        (v{record.version}
        {record.kind === 'SPF' && ` · ${record.lookupCount}/10 DNS lookups`})
      </p>
      <p className="mt-1">
        Connection:{' '}
        <strong>{record.connection ? record.connection.status : 'not checked yet'}</strong>
        {record.connection &&
          ` (checked ${new Date(record.connection.checkedAt).toLocaleString()})`}
      </p>
    </div>
  );
}

export function HostedDnsCard({
  domainId,
  canEdit,
}: Readonly<{ domainId: string; canEdit: boolean }>) {
  const qc = useQueryClient();
  const key = ['hosted-dns', domainId];
  const records = useQuery({ queryKey: key, queryFn: () => fetchHostedRecords(domainId) });
  const services = useQuery({
    queryKey: ['hosted-services', domainId],
    queryFn: () => fetchHostedServices(domainId),
  });
  const dmarc = records.data?.find((r) => r.kind === 'DMARC' && r.active);
  const spf = records.data?.find((r) => r.kind === 'SPF' && r.active);
  const [policyDraft, setPolicyDraft] = useState<'none' | 'quarantine' | 'reject' | null>(null);
  const policy = policyDraft ?? dmarc?.policy ?? 'none';
  const setPolicy = setPolicyDraft;
  // null = "not edited": show the saved SPF value. An edited empty list ([] / '')
  // is a real choice and must stay distinct from untouched state, otherwise the
  // last saved service could never be unchecked and editing one field would
  // wipe the other.
  const [pickedDraft, setPickedDraft] = useState<string[] | null>(null);
  const [rangesDraft, setRangesDraft] = useState<string | null>(null);
  const picked = pickedDraft ?? spf?.services ?? [];
  const ranges = rangesDraft ?? (spf?.ipRanges ?? []).join(', ');
  const done = () => qc.invalidateQueries({ queryKey: key });
  const dmarcMut = useMutation({
    mutationFn: () => saveHostedDmarc(domainId, { policy }),
    onSuccess: done,
  });
  const spfMut = useMutation({
    mutationFn: () =>
      saveHostedSpf(domainId, {
        services: picked,
        ipRanges: ranges.split(/[\s,]+/).filter(Boolean),
        linkedRecordIds: spf?.linkedRecordIds ?? [],
      }),
    onSuccess: async () => {
      await done();
      setPickedDraft(null);
      setRangesDraft(null);
    },
  });
  const off = useMutation({
    mutationFn: (kind: 'DMARC' | 'SPF') => disableHosted(domainId, kind),
    onSuccess: done,
  });
  // Hosted DNS is disabled server-side (404) unless explicitly enabled; hide the card then.
  if (records.isError) return null;

  return (
    <Card data-testid="hosted-dns-card">
      <h2 className="text-h3 font-semibold">Hosted DMARC &amp; SPF</h2>
      <p className="mt-1 text-body-sm text-on-surface-muted">
        Change your policy or sending services here instead of editing DNS each
        time. You add one record once; we keep it current and warn you if it is
        removed.
      </p>

      <h3 className="mt-4 text-body font-semibold">DMARC</h3>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Select
          aria-label="DMARC policy"
          className="w-auto"
          disabled={!canEdit}
          value={policy}
          onChange={(e) => setPolicy(e.target.value as typeof policy)}
        >
          <option value="none">none (monitor)</option>
          <option value="quarantine">quarantine</option>
          <option value="reject">reject</option>
        </Select>
        {canEdit && (
          <Button size="sm" disabled={dmarcMut.isPending} onClick={() => dmarcMut.mutate()}>
            {dmarc ? 'Update policy' : 'Enable hosted DMARC'}
          </Button>
        )}
        {canEdit && dmarc && (
          <Button size="sm" variant="secondary" onClick={() => off.mutate('DMARC')}>
            Stop hosting
          </Button>
        )}
      </div>
      {dmarcMut.error && <Alert variant="error" className="mt-2">{errText(dmarcMut.error, 'Could not save.')}</Alert>}
      {dmarc && <SetupInstruction record={dmarc} />}

      <h3 className="mt-5 text-body font-semibold">SPF</h3>
      {canEdit && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-3">
            {(services.data ?? []).map((s) => (
              <label key={s.key} className="flex items-center gap-1 text-body-sm">
                <input
                  type="checkbox"
                  checked={picked.includes(s.key)}
                  onChange={(e) =>
                    setPickedDraft(
                      e.target.checked
                        ? [...picked.filter((x) => x !== s.key), s.key]
                        : picked.filter((x) => x !== s.key),
                    )
                  }
                />
                {s.label}
              </label>
            ))}
          </div>
          <Input
            aria-label="Extra IP ranges"
            placeholder="Extra IP ranges, e.g. 203.0.113.0/24"
            value={ranges}
            onChange={(e) => setRangesDraft(e.target.value)}
          />
          <div className="flex gap-2">
            <Button size="sm" disabled={spfMut.isPending} onClick={() => spfMut.mutate()}>
              {spf ? 'Update SPF' : 'Enable hosted SPF'}
            </Button>
            {spf && (
              <Button size="sm" variant="secondary" onClick={() => off.mutate('SPF')}>
                Stop hosting
              </Button>
            )}
          </div>
        </div>
      )}
      {spfMut.error && <Alert variant="error" className="mt-2">{errText(spfMut.error, 'Could not save.')}</Alert>}
      {spf && <SetupInstruction record={spf} />}
    </Card>
  );
}

export { CloudflareCard };

/** Agency tools for one domain. Role-aware: viewers see, never change. */
export function AgencyToolsSection({
  domainId,
}: Readonly<{ domainId: string }>) {
  const { activeWorkspace, canEdit, canManageWorkspace } = useActiveWorkspace();
  const [open, setOpen] = useState(false);
  // Advanced DNS and sharing tools stay out of the way until asked for; nothing is fetched while closed.
  return (
    <section aria-label="Advanced tools" className="mt-6 space-y-4">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-outline-subtle px-4 py-3 text-left hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <span>
          <span className="block text-[18px] font-semibold text-on-surface">Advanced tools</span>
          <span className="block text-body-sm text-on-surface-muted">
            Report links and Cloudflare. Most stores do not need these.
          </span>
        </span>
        <span className="text-body-sm font-semibold text-primary">{open ? "Hide" : "Show"}</span>
      </button>
      {open && (
        <div className="space-y-4">
      <ReportLinksCard domainId={domainId} canEdit={canEdit} />
        <HostedDnsCard domainId={domainId} canEdit={canEdit} />
        {activeWorkspace && (
          <DnsFixPanel
            workspaceId={activeWorkspace.id}
            domainId={domainId}
            canManage={canManageWorkspace}
            canRequest={canEdit}
          />
        )}
        {activeWorkspace && (
          <CloudflareCard
            workspaceId={activeWorkspace.id}
            domainId={domainId}
            canManage={canManageWorkspace}
          />
        )}
        {activeWorkspace && (
          <FixProposalsCard
            workspaceId={activeWorkspace.id}
            canDecide={canManageWorkspace}
            hideProposed
          />
        )}
        </div>
      )}
    </section>
  );
}

/**
 * Fix Wizard entry point: only shown for a verified domain in the active
 * workspace, to owners/admins. DNS is only ever changed after an explicit
 * preview + confirmation (or an approved proposal).
 */
export function WizardCloudflareSection({
  domainName,
}: Readonly<{ domainName: string }>) {
  const { activeWorkspace, canManageWorkspace } = useActiveWorkspace();
  const domains = useQuery({
    queryKey: ['wizard-domains', activeWorkspace?.id],
    enabled: Boolean(activeWorkspace) && canManageWorkspace,
    queryFn: () =>
      apiRequest<{
        items: Array<{ id: string; name: string; isVerified: boolean }>;
      }>('/domains?page=1&limit=100'),
  });
  const match = domains.data?.items.find(
    (d) => d.name.toLowerCase() === domainName.toLowerCase() && d.isVerified,
  );
  if (!activeWorkspace || !canManageWorkspace || !match) return null;
  return (
    <section aria-label="Apply with Cloudflare" className="space-y-3">
      <p className="text-body-sm text-on-surface-muted">
        Your domain uses Cloudflare? Connect it to apply a fix without editing
        DNS by hand. You always see the exact change first.
      </p>
      <DnsFixPanel
        workspaceId={activeWorkspace.id}
        domainId={match.id}
        canManage={canManageWorkspace}
        canRequest={canManageWorkspace}
      />
      <CloudflareCard
        workspaceId={activeWorkspace.id}
        domainId={match.id}
        canManage={canManageWorkspace}
      />
    </section>
  );
}
