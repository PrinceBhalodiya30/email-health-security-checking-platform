'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useActiveWorkspace } from '@/features/workspaces/use-active-workspace';
import { apiRequest } from '@/lib/api/client';
import {
  applyCloudflareFix,
  connectCloudflare,
  createReportLink,
  disableHosted,
  disconnectCloudflare,
  fetchCloudflareStatus,
  fetchHostedRecords,
  fetchHostedServices,
  fetchReportLinks,
  planCloudflareFix,
  revokeReportLink,
  saveHostedDmarc,
  saveHostedSpf,
} from '@/features/pro/api/pro.api';
import {
  FixProposalsCard,
  RequestHelpCard,
} from '@/features/pro/components/fix-proposals';
import type {
  CloudflareAction,
  CloudflarePlan,
  HostedRecord,
} from '@/features/pro/api/pro.api';

const errText = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message : fallback;
const field =
  'rounded-md border border-outline bg-surface px-3 py-2 text-[13px] disabled:opacity-60';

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
      <h2 className="text-[16px] font-semibold">Client report links</h2>
      <p className="mt-1 text-[13px] text-on-surface-muted">
        Public, read-only, branded reports for your client. Revoke any link at
        any time.
      </p>
      {canEdit && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className="text-[13px]">
            Expires in{' '}
            <input
              type="number"
              min={1}
              max={365}
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className={`${field} w-20`}
            />{' '}
            days
          </label>
          <Button size="sm" disabled={create.isPending} onClick={() => create.mutate()}>
            Create link
          </Button>
        </div>
      )}
      {fresh && (
        <p className="mt-3 break-all rounded bg-surface-subtle p-2 font-mono text-[12px]" role="status">
          {fresh}
          <span className="block text-on-surface-muted">
            Copy it now: it is shown only once.
          </span>
        </p>
      )}
      {create.error && (
        <p role="alert" className="mt-2 text-[13px] text-error">
          {errText(create.error, 'Could not create link.')}
        </p>
      )}
      <ul className="mt-3 space-y-2">
        {(links.data ?? []).map((l) => (
          <li key={l.id} className="flex items-center justify-between gap-3 text-[13px]">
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
          <li className="text-[13px] text-on-surface-muted">No links yet.</li>
        )}
      </ul>
    </Card>
  );
}

function SetupInstruction({ record }: Readonly<{ record: HostedRecord }>) {
  return (
    <div className="mt-2 rounded bg-surface-subtle p-3 text-[12px]">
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
  const [picked, setPicked] = useState<string[]>([]);
  const [ranges, setRanges] = useState('');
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
    onSuccess: done,
  });
  const off = useMutation({
    mutationFn: (kind: 'DMARC' | 'SPF') => disableHosted(domainId, kind),
    onSuccess: done,
  });
  return (
    <Card data-testid="hosted-dns-card">
      <h2 className="text-[16px] font-semibold">Hosted DMARC &amp; SPF</h2>
      <p className="mt-1 text-[13px] text-on-surface-muted">
        Change your policy or sending services here instead of editing DNS each
        time. You add one record once; we keep it current and warn you if it is
        removed.
      </p>

      <h3 className="mt-4 text-[14px] font-semibold">DMARC</h3>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <select
          aria-label="DMARC policy"
          className={field}
          disabled={!canEdit}
          value={policy}
          onChange={(e) => setPolicy(e.target.value as typeof policy)}
        >
          <option value="none">none (monitor)</option>
          <option value="quarantine">quarantine</option>
          <option value="reject">reject</option>
        </select>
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
      {dmarcMut.error && <p role="alert" className="mt-2 text-[13px] text-error">{errText(dmarcMut.error, 'Could not save.')}</p>}
      {dmarc && <SetupInstruction record={dmarc} />}

      <h3 className="mt-5 text-[14px] font-semibold">SPF</h3>
      {canEdit && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-3">
            {(services.data ?? []).map((s) => (
              <label key={s.key} className="flex items-center gap-1 text-[13px]">
                <input
                  type="checkbox"
                  checked={picked.includes(s.key) || (spf?.services.includes(s.key) && picked.length === 0) || false}
                  onChange={(e) =>
                    setPicked((p) => {
                      const base = p.length === 0 && spf ? spf.services : p;
                      return e.target.checked ? [...base, s.key] : base.filter((x) => x !== s.key);
                    })
                  }
                />
                {s.label}
              </label>
            ))}
          </div>
          <input
            className={`${field} w-full`}
            placeholder="Extra IP ranges, e.g. 203.0.113.0/24"
            value={ranges}
            onChange={(e) => setRanges(e.target.value)}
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
      {spfMut.error && <p role="alert" className="mt-2 text-[13px] text-error">{errText(spfMut.error, 'Could not save.')}</p>}
      {spf && <SetupInstruction record={spf} />}
    </Card>
  );
}

export function CloudflareCard({
  workspaceId,
  domainId,
  canManage,
  hostedDmarc,
  hostedSpf,
}: Readonly<{
  workspaceId: string;
  domainId: string;
  canManage: boolean;
  hostedDmarc: boolean;
  hostedSpf: boolean;
}>) {
  const qc = useQueryClient();
  const key = ['cloudflare', workspaceId];
  const status = useQuery({ queryKey: key, queryFn: () => fetchCloudflareStatus(workspaceId) });
  const [token, setToken] = useState('');
  const [service, setService] = useState('google');
  const [plan, setPlan] = useState<{ action: CloudflareAction; plan: CloudflarePlan } | null>(null);
  const [applied, setApplied] = useState<string | null>(null);
  const connect = useMutation({
    mutationFn: () => connectCloudflare(workspaceId, token.trim()),
    onSuccess: async () => {
      setToken('');
      await qc.invalidateQueries({ queryKey: key });
    },
  });
  const disconnect = useMutation({
    mutationFn: () => disconnectCloudflare(workspaceId),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  const preview = useMutation({
    mutationFn: (action: CloudflareAction) =>
      planCloudflareFix(domainId, { action, service: action === 'SPF_ADD_SERVICE' ? service : undefined }).then((p) => ({ action, plan: p })),
    onSuccess: (p) => { setApplied(null); setPlan(p); },
  });
  const apply = useMutation({
    mutationFn: (action: CloudflareAction) =>
      applyCloudflareFix(domainId, { action, service: action === 'SPF_ADD_SERVICE' ? service : undefined }),
    onSuccess: (r) => { setApplied(`Applied ${r.applied} change(s).`); setPlan(null); },
  });
  if (!canManage) return null;
  return (
    <Card data-testid="cloudflare-card">
      <h2 className="text-[16px] font-semibold">Cloudflare one-click fixes</h2>
      {status.data && !status.data.configured && (
        <p className="mt-2 text-[13px] text-on-surface-muted">
          Not available: the server has no Cloudflare encryption key configured.
        </p>
      )}
      {status.data?.configured && !status.data.connected && (
        <div className="mt-3 flex flex-wrap gap-2">
          <input
            type="password"
            autoComplete="off"
            className={`${field} min-w-[16rem] flex-1`}
            placeholder="Cloudflare API token (Zone → DNS → Edit)"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          <Button size="sm" disabled={connect.isPending || token.length < 20} onClick={() => connect.mutate()}>
            Connect
          </Button>
        </div>
      )}
      {connect.error && <p role="alert" className="mt-2 text-[13px] text-error">{errText(connect.error, 'Could not connect.')}</p>}
      {status.data?.connected && (
        <div className="mt-3 space-y-3 text-[13px]">
          <p>
            Connected (token ending {status.data.tokenLast4}).{' '}
            <button className="text-primary underline" onClick={() => disconnect.mutate()}>
              Disconnect
            </button>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Sending service" className={field} value={service} onChange={(e) => setService(e.target.value)}>
              <option value="google">Google Workspace</option>
              <option value="microsoft365">Microsoft 365</option>
              <option value="sendgrid">SendGrid</option>
              <option value="mailchimp">Mailchimp</option>
              <option value="amazonses">Amazon SES</option>
              <option value="mailgun">Mailgun</option>
              <option value="postmark">Postmark</option>
              <option value="zoho">Zoho Mail</option>
              <option value="shopify">Shopify</option>
            </select>
            <Button size="sm" variant="secondary" onClick={() => preview.mutate('SPF_ADD_SERVICE')}>
              Preview: add to SPF
            </Button>
            {hostedSpf && (
              <Button size="sm" variant="secondary" onClick={() => preview.mutate('SPF_USE_HOSTED')}>
                Preview: use hosted SPF
              </Button>
            )}
            {hostedDmarc && (
              <Button size="sm" variant="secondary" onClick={() => preview.mutate('DMARC_USE_HOSTED')}>
                Preview: use hosted DMARC
              </Button>
            )}
          </div>
          {preview.error && <p role="alert" className="text-error">{errText(preview.error, 'Could not preview.')}</p>}
          {plan && (
            <div className="rounded border border-outline-subtle p-3" data-testid="cloudflare-plan">
              {plan.plan.blocked ? (
                <p role="alert" className="text-error">{plan.plan.blocked}</p>
              ) : (
                <>
                  <p className="font-semibold">Only these records in {plan.plan.zone} will change:</p>
                  {plan.plan.changes.map((c) => (
                    <div key={`${c.type}-${c.name}`} className="mt-2 font-mono text-[12px]">
                      <p>{c.op.toUpperCase()} {c.type} {c.name}</p>
                      {c.before && <p className="text-error">− {c.before}</p>}
                      <p className="text-success">+ {c.after}</p>
                      {c.reason && <p className="font-sans text-on-surface-muted">{c.reason}</p>}
                    </div>
                  ))}
                  <Button size="sm" className="mt-3" disabled={apply.isPending || plan.plan.changes.every((c) => c.op === 'noop')} onClick={() => apply.mutate(plan.action)}>
                    Apply change
                  </Button>
                </>
              )}
            </div>
          )}
          {apply.error && <p role="alert" className="text-error">{errText(apply.error, 'Could not apply.')}</p>}
          {applied && <p role="status" className="text-success">{applied}</p>}
        </div>
      )}
    </Card>
  );
}

/** Agency tools for one domain. Role-aware: viewers see, never change. */
export function AgencyToolsSection({
  domainId,
}: Readonly<{ domainId: string }>) {
  const { activeWorkspace, canEdit, canManageWorkspace } = useActiveWorkspace();
  const records = useQuery({
    queryKey: ['hosted-dns', domainId],
    queryFn: () => fetchHostedRecords(domainId),
  });
  const has = (kind: 'DMARC' | 'SPF') =>
    Boolean(records.data?.some((r) => r.kind === kind && r.active));
  return (
    <section aria-label="Agency tools" className="mt-6 space-y-4">
      <h2 className="text-[18px] font-semibold text-on-surface">
        Agency tools
      </h2>
      <ReportLinksCard domainId={domainId} canEdit={canEdit} />
      <HostedDnsCard domainId={domainId} canEdit={canEdit} />
      {activeWorkspace && (
        <CloudflareCard
          workspaceId={activeWorkspace.id}
          domainId={domainId}
          canManage={canManageWorkspace}
          hostedDmarc={has('DMARC')}
          hostedSpf={has('SPF')}
        />
      )}
      {activeWorkspace && canEdit && (
        <RequestHelpCard
          workspaceId={activeWorkspace.id}
          domainId={domainId}
        />
      )}
      {activeWorkspace && (
        <FixProposalsCard
          workspaceId={activeWorkspace.id}
          canDecide={canManageWorkspace}
        />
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
  const records = useQuery({
    queryKey: ['hosted-dns', match?.id],
    enabled: Boolean(match),
    queryFn: () => fetchHostedRecords(match?.id ?? ''),
  });
  if (!activeWorkspace || !canManageWorkspace || !match) return null;
  const has = (kind: 'DMARC' | 'SPF') =>
    Boolean(records.data?.some((r) => r.kind === kind && r.active));
  return (
    <section aria-label="Apply with Cloudflare" className="space-y-3">
      <p className="text-[13px] text-on-surface-muted">
        Your domain uses Cloudflare? Connect it to apply a fix without editing
        DNS by hand. You always see the exact change first.
      </p>
      <CloudflareCard
        workspaceId={activeWorkspace.id}
        domainId={match.id}
        canManage={canManageWorkspace}
        hostedDmarc={has('DMARC')}
        hostedSpf={has('SPF')}
      />
      <RequestHelpCard workspaceId={activeWorkspace.id} domainId={match.id} />
    </section>
  );
}
