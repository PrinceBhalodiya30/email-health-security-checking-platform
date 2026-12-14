'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useCurrentUser } from '@/features/auth/current-user';
import {
  applyCloudflareFix,
  connectCloudflare,
  disconnectCloudflare,
  fetchCloudflareDomainState,
  fetchCloudflareFixes,
  fetchCloudflareHistory,
  fetchCloudflareZones,
  planCloudflareFix,
  selectCloudflareZone,
} from '@/features/pro/api/pro.api';
import type {
  CloudflareApplyResult,
  CloudflareChangeStatus,
  CloudflareFixOption,
  CloudflarePlan,
} from '@/features/pro/api/pro.api';
import { useCreateUserScanMutation } from '@/features/scanner/hooks/use-public-scan';
import { ApiError } from '@/lib/api/client';

const field =
  'rounded-md border border-outline bg-surface px-3 py-2 text-[13px] disabled:opacity-60';

export function errText(e: unknown, fallback: string): string {
  if (e instanceof ApiError && e.statusCode === 429) {
    const wait = e.retryAfterSeconds
      ? ` Try again in ${e.retryAfterSeconds}s.`
      : ' Try again shortly.';
    return `Too many requests.${wait}`;
  }
  return e instanceof Error && e.message ? e.message : fallback;
}

type ResultStatus = CloudflareChangeStatus | CloudflareApplyResult['status'];

const STATUS_LABEL: Record<ResultStatus, string> = {
  VERIFIED: 'Fixed',
  VERIFICATION_PENDING: 'Verification pending',
  FAILED: 'Failed',
  PENDING: 'In progress',
  UNCHANGED: 'Already fixed',
};

const STATUS_CLASS: Record<ResultStatus, string> = {
  VERIFIED: 'bg-pass-container text-on-pass-container',
  UNCHANGED: 'bg-pass-container text-on-pass-container',
  VERIFICATION_PENDING: 'bg-warn-container text-on-warn-container',
  PENDING: 'bg-warn-container text-on-warn-container',
  FAILED: 'bg-error-container text-on-error-container',
};

export function ChangeStatusPill({ status }: Readonly<{ status: ResultStatus }>) {
  return (
    <span
      data-testid="cloudflare-status-pill"
      className={`inline-block rounded-full px-2 py-0.5 text-[12px] font-medium ${STATUS_CLASS[status]}`}
    >
      {STATUS_LABEL[status]}
    </span>
  );
}

function ChangeDiff({ changes }: Readonly<{ changes: CloudflarePlan['changes'] }>) {
  return (
    <>
      {changes.map((c) => (
        <div
          key={`${c.op}-${c.type}-${c.name}`}
          className="mt-2 break-all font-mono text-[12px]"
        >
          <p>
            {c.op.toUpperCase()} {c.type} {c.name}
          </p>
          {c.before && <p className="text-error">− {c.before}</p>}
          <p className="text-success">+ {c.after}</p>
          {c.reason && (
            <p className="font-sans text-on-surface-muted">{c.reason}</p>
          )}
        </div>
      ))}
    </>
  );
}

function ConnectForm({
  workspaceId,
  onConnected,
}: Readonly<{ workspaceId: string; onConnected: () => Promise<unknown> }>) {
  const [token, setToken] = useState('');
  const connect = useMutation({
    mutationFn: () => connectCloudflare(workspaceId, token.trim()),
    onSuccess: async () => {
      setToken('');
      await onConnected();
    },
  });
  return (
    <div className="mt-3 space-y-2" data-testid="cloudflare-connect">
      <p className="text-[13px] text-on-surface-muted">
        Create an API token in Cloudflare with only these permissions, limited
        to the one zone you want to fix:{' '}
        <strong>Zone → DNS → Edit</strong> and <strong>Zone → Zone → Read</strong>.
        We encrypt it and never show it again. Connecting does not change any
        DNS record.
      </p>
      <div className="flex flex-wrap gap-2">
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label="Cloudflare API token"
          className={`${field} min-w-[16rem] flex-1`}
          placeholder="Cloudflare API token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <Button
          size="sm"
          disabled={connect.isPending || token.trim().length < 20}
          onClick={() => connect.mutate()}
        >
          {connect.isPending ? 'Checking token…' : 'Connect'}
        </Button>
      </div>
      {connect.error && (
        <p role="alert" className="text-[13px] text-error">
          {errText(connect.error, 'Could not connect.')}
        </p>
      )}
    </div>
  );
}

function ZonePicker({
  domainId,
  domainName,
  onSelected,
  onCancel,
}: Readonly<{
  domainId: string;
  domainName: string;
  onSelected: (
    result: Awaited<ReturnType<typeof selectCloudflareZone>>,
  ) => Promise<unknown>;
  onCancel?: () => void;
}>) {
  const zones = useQuery({
    queryKey: ['cloudflare-zones', domainId],
    queryFn: () => fetchCloudflareZones(domainId),
    retry: false,
  });
  const [chosen, setChosen] = useState('');
  const pick = chosen || zones.data?.selectedZoneId || zones.data?.zones[0]?.id || '';
  const select = useMutation({
    mutationFn: () => selectCloudflareZone(domainId, pick),
    onSuccess: onSelected,
  });
  return (
    <div className="mt-3 space-y-2" data-testid="cloudflare-zone-picker">
      <p className="text-[13px]">
        Choose the Cloudflare zone that contains <strong>{domainName}</strong>.
        We check that the zone really contains this domain and that your token
        can edit its DNS.
      </p>
      {zones.isLoading && (
        <p className="text-[13px] text-on-surface-muted">Loading zones…</p>
      )}
      {zones.error && (
        <p role="alert" className="text-[13px] text-error">
          {errText(zones.error, 'Could not load your Cloudflare zones.')}
        </p>
      )}
      {zones.data && zones.data.zones.length === 0 && (
        <p role="alert" className="text-[13px] text-error">
          None of the {zones.data.accessibleZones} zone(s) this token can see
          contain {domainName}. Check you connected the right Cloudflare
          account, or reconnect with a token for the right zone.
        </p>
      )}
      {zones.data && zones.data.accessibleZones > 1 && (
        <p className="text-[12px] text-on-surface-muted">
          This token can access {zones.data.accessibleZones} zones. For least
          privilege, create a token limited to just this zone.
        </p>
      )}
      {zones.data && zones.data.zones.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Cloudflare zone"
            className={field}
            value={pick}
            onChange={(e) => setChosen(e.target.value)}
          >
            {zones.data.zones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.name}
                {z.status && z.status !== 'active' ? ` (${z.status})` : ''}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            disabled={select.isPending || !pick}
            onClick={() => select.mutate()}
          >
            {select.isPending ? 'Checking…' : 'Use this zone'}
          </Button>
          {onCancel && (
            <Button size="sm" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          )}
        </div>
      )}
      {select.error && (
        <p role="alert" className="text-[13px] text-error">
          {errText(select.error, 'Could not use that zone.')}
        </p>
      )}
    </div>
  );
}

function FixWorkflow({
  domainId,
  domainName,
  zoneName,
}: Readonly<{ domainId: string; domainName: string; zoneName: string }>) {
  const qc = useQueryClient();
  const user = useCurrentUser();
  const rescan = useCreateUserScanMutation(user.id);
  const fixes = useQuery({
    queryKey: ['cloudflare-fixes', domainId],
    queryFn: () => fetchCloudflareFixes(domainId),
  });
  const [service, setService] = useState('google');
  const [preview, setPreview] = useState<{
    fix: CloudflareFixOption;
    service: string | undefined;
    plan: CloudflarePlan;
  } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [result, setResult] = useState<CloudflareApplyResult | null>(null);
  const [scanId, setScanId] = useState<string | null>(null);

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['cloudflare-history', domainId] }),
      qc.invalidateQueries({ queryKey: ['cloudflare-fixes', domainId] }),
      qc.invalidateQueries({ queryKey: ['domains'] }),
    ]);

  const previewMut = useMutation({
    mutationFn: async (fix: CloudflareFixOption) => {
      const svc = fix.needsService ? service : undefined;
      const plan = await planCloudflareFix(domainId, {
        action: fix.action,
        service: svc,
      });
      return { fix, service: svc, plan };
    },
    onSuccess: (p) => {
      setResult(null);
      setScanId(null);
      setConfirmed(false);
      setPreview(p);
    },
  });

  const applyMut = useMutation({
    mutationFn: (p: NonNullable<typeof preview>) =>
      applyCloudflareFix(domainId, { action: p.fix.action, service: p.service }),
    onSuccess: async (r) => {
      setResult(r);
      setPreview(null);
      setConfirmed(false);
      await refresh();
      // Refresh the domain's scan so the report reflects the new DNS.
      if (r.status !== 'UNCHANGED') {
        try {
          const created = await rescan.mutateAsync(domainName);
          setScanId(created.scanId);
        } catch {
          /* the scan can be started manually; the DNS result stands */
        }
      }
    },
    onError: async () => {
      setResult(null);
      await refresh();
    },
  });

  const canApply =
    preview !== null &&
    !preview.plan.blocked &&
    !preview.plan.changes.every((c) => c.op === 'noop');

  return (
    <div className="space-y-3" data-testid="cloudflare-fixes">
      {fixes.isLoading && (
        <p className="text-[13px] text-on-surface-muted">Loading fixes…</p>
      )}
      {fixes.error && (
        <p role="alert" className="text-[13px] text-error">
          {errText(fixes.error, 'Could not load the available fixes.')}
        </p>
      )}
      {fixes.data && (
        <ul className="space-y-2">
          {fixes.data.fixes.map((fix) => (
            <li
              key={fix.action}
              className="rounded border border-outline-subtle p-3"
              data-testid={`cloudflare-fix-${fix.action}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-[14rem] flex-1">
                  <p className="text-[13px] font-semibold">
                    {fix.title}{' '}
                    {fix.recommended && (
                      <span className="ml-1 rounded-full bg-warn-container px-2 py-0.5 text-[11px] font-medium text-on-warn-container">
                        Recommended
                      </span>
                    )}
                  </p>
                  <p className="text-[12px] text-on-surface-muted">
                    {fix.description}
                  </p>
                  {!fix.available && fix.unavailableReason && (
                    <p className="mt-1 text-[12px] text-on-surface-muted">
                      {fix.unavailableReason}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {fix.needsService && (
                    <select
                      aria-label="Sending service"
                      className={field}
                      value={service}
                      onChange={(e) => setService(e.target.value)}
                    >
                      {fixes.data.services.map((s) => (
                        <option key={s.key} value={s.key}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={
                      !fix.available || previewMut.isPending || applyMut.isPending
                    }
                    onClick={() => previewMut.mutate(fix)}
                  >
                    {previewMut.isPending &&
                    previewMut.variables?.action === fix.action
                      ? 'Reading Cloudflare…'
                      : 'Preview changes'}
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {previewMut.error && (
        <p role="alert" className="text-[13px] text-error">
          {errText(previewMut.error, 'Could not preview this fix.')}
        </p>
      )}

      {preview && (
        <div
          className="rounded border border-outline-subtle p-3"
          data-testid="cloudflare-plan"
        >
          {preview.plan.blocked ? (
            <p role="alert" className="text-[13px] text-error">
              {preview.plan.blocked}
            </p>
          ) : (
            <>
              <p className="text-[13px] font-semibold">
                Only these records in {preview.plan.zone} will change:
              </p>
              <ChangeDiff changes={preview.plan.changes} />
              {canApply ? (
                <div className="mt-3 space-y-2">
                  <label className="flex items-start gap-2 text-[13px]">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    <span>
                      I understand this changes live DNS records for{' '}
                      <strong>{zoneName}</strong>. The previous value is saved
                      in the change history.
                    </span>
                  </label>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      disabled={!confirmed || applyMut.isPending}
                      onClick={() => applyMut.mutate(preview)}
                    >
                      {applyMut.isPending
                        ? 'Applying and verifying…'
                        : 'Apply fix'}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={applyMut.isPending}
                      onClick={() => setPreview(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="mt-2 text-[13px] text-on-surface-muted">
                  Nothing needs to change.
                </p>
              )}
            </>
          )}
        </div>
      )}

      {applyMut.error && (
        <p
          role="alert"
          className="rounded border border-error/30 bg-error-container p-3 text-[13px] text-on-error-container"
          data-testid="cloudflare-apply-error"
        >
          <ChangeStatusPill status="FAILED" />{' '}
          {errText(applyMut.error, 'The change could not be applied.')}
        </p>
      )}
      {result && (
        <div
          role="status"
          className="rounded border border-outline-subtle p-3 text-[13px]"
          data-testid="cloudflare-result"
        >
          <p>
            <ChangeStatusPill status={result.status} />{' '}
            {result.status === 'VERIFIED' &&
              `Cloudflare now shows the new value (${result.applied} record changed).`}
            {result.status === 'UNCHANGED' &&
              'The record already had the intended value, so nothing was changed.'}
            {result.status === 'VERIFICATION_PENDING' &&
              'The change was sent to Cloudflare but we could not confirm it yet.'}
          </p>
          {result.verification?.publicDns && result.status === 'VERIFIED' && (
            <p className="mt-1 text-on-surface-muted" data-testid="cloudflare-public-dns">
              {result.verification.publicDns === 'MATCHES' &&
                'Public DNS already serves the new value.'}
              {result.verification.publicDns === 'NOT_YET' &&
                'Public DNS has not picked up the new value yet. Caches can take a while; the new scan may still show the old value.'}
              {result.verification.publicDns === 'UNKNOWN' &&
                'We could not check public DNS right now.'}
            </p>
          )}
          {result.note && (
            <p className="mt-1 text-on-surface-muted">{result.note}</p>
          )}
          {result.verification && result.verification.problems.length > 0 && (
            <ul className="mt-1 list-disc pl-5 text-on-surface-muted">
              {result.verification.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {scanId && (
            <p className="mt-2">
              A new scan has started.{' '}
              <Link className="text-primary underline" href={`/scans/${scanId}`}>
                View scan results
              </Link>
              . DNS caches can take a little while to show the new value.
            </p>
          )}
          {rescan.isPending && (
            <p className="mt-2 text-on-surface-muted">Starting a new scan…</p>
          )}
        </div>
      )}
    </div>
  );
}

export function CloudflareHistory({ domainId }: Readonly<{ domainId: string }>) {
  const history = useQuery({
    queryKey: ['cloudflare-history', domainId],
    queryFn: () => fetchCloudflareHistory(domainId),
  });
  if (history.isLoading) return null;
  return (
    <div className="mt-4" data-testid="cloudflare-history">
      <h3 className="text-[14px] font-semibold">DNS change history</h3>
      {history.error && (
        <p role="alert" className="mt-1 text-[13px] text-error">
          {errText(history.error, 'Could not load the change history.')}
        </p>
      )}
      {history.data && history.data.length === 0 && (
        <p className="mt-1 text-[13px] text-on-surface-muted">
          No changes have been applied through Cloudflare yet.
        </p>
      )}
      {history.data && history.data.length > 0 && (
        <ul className="mt-2 space-y-2">
          {history.data.map((h) => (
            <li
              key={h.id}
              className="rounded border border-outline-subtle p-2 text-[12px]"
            >
              <p className="flex flex-wrap items-center gap-2">
                <ChangeStatusPill status={h.status} />
                <span className="font-medium">{h.action.replaceAll('_', ' ')}</span>
                <span className="text-on-surface-muted">
                  {new Date(h.createdAt).toLocaleString()} · {h.appliedBy}
                  {h.viaProposal ? ' · approved from a support proposal' : ''}
                </span>
              </p>
              <ChangeDiff changes={h.changes} />
              {h.error && (
                <p className="mt-1 text-on-surface-muted">{h.error}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function CloudflareCard({
  workspaceId,
  domainId,
  canManage,
}: Readonly<{
  workspaceId: string;
  domainId: string;
  canManage: boolean;
}>) {
  const qc = useQueryClient();
  const key = ['cloudflare-domain', domainId];
  const state = useQuery({
    queryKey: key,
    queryFn: () => fetchCloudflareDomainState(domainId),
    enabled: canManage,
  });
  const [changingZone, setChangingZone] = useState(false);
  const [editUnconfirmed, setEditUnconfirmed] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const reload = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: key }),
      qc.invalidateQueries({ queryKey: ['cloudflare-zones', domainId] }),
      qc.invalidateQueries({ queryKey: ['cloudflare-fixes', domainId] }),
      qc.invalidateQueries({ queryKey: ['cloudflare', workspaceId] }),
    ]);
  const disconnect = useMutation({
    mutationFn: () => disconnectCloudflare(workspaceId),
    onSuccess: async () => {
      setConfirmDisconnect(false);
      setChangingZone(false);
      await reload();
    },
  });
  if (!canManage) return null;
  const d = state.data;
  return (
    <Card data-testid="cloudflare-card">
      <h2 className="text-[16px] font-semibold">Apply with Cloudflare</h2>
      {state.isLoading && (
        <p className="mt-2 text-[13px] text-on-surface-muted">Loading…</p>
      )}
      {state.error && (
        <p role="alert" className="mt-2 text-[13px] text-error">
          {errText(state.error, 'Could not load the Cloudflare connection.')}
        </p>
      )}
      {d && !d.configured && (
        <p className="mt-2 text-[13px] text-on-surface-muted">
          Not available: the server has no Cloudflare encryption key configured.
        </p>
      )}
      {d && d.configured && !d.domainVerified && (
        <p className="mt-2 text-[13px] text-on-surface-muted">
          Verify ownership of {d.domainName} first. DNS changes are limited to
          domains you have proven you own.
        </p>
      )}
      {d && d.configured && d.domainVerified && !d.connected && (
        <ConnectForm workspaceId={workspaceId} onConnected={reload} />
      )}
      {d && d.configured && d.domainVerified && d.connected && (
        <div className="mt-3 text-[13px]">
          <p data-testid="cloudflare-connection-status">
            <span className="rounded-full bg-pass-container px-2 py-0.5 text-[12px] font-medium text-on-pass-container">
              Connected
            </span>{' '}
            token ending {d.tokenLast4}
            {d.zone && (
              <>
                {' · zone '}
                <strong>{d.zone.zoneName}</strong>
              </>
            )}
            {' · '}
            {d.zone && (
              <button
                className="text-primary underline"
                onClick={() => setChangingZone((v) => !v)}
              >
                Change zone
              </button>
            )}
            {d.zone && ' · '}
            <button
              className="text-primary underline"
              onClick={() => setConfirmDisconnect(true)}
            >
              Disconnect
            </button>
          </p>
          {editUnconfirmed && d.zone && (
            <p
              role="note"
              data-testid="cloudflare-edit-unconfirmed"
              className="mt-2 text-[12px] text-on-surface-muted"
            >
              Cloudflare could not confirm that this token can edit DNS. We can
              read the zone, and edit access will be confirmed when you apply
              your first change. Nothing has been changed.
            </p>
          )}
          {(!d.zone || changingZone) && (
            <ZonePicker
              domainId={domainId}
              domainName={d.domainName}
              onSelected={async (r) => {
                setChangingZone(false);
                setEditUnconfirmed(r.permissions.dnsEdit === null);
                await reload();
              }}
              onCancel={changingZone ? () => setChangingZone(false) : undefined}
            />
          )}
          {d.zone && !changingZone && (
            <div className="mt-3">
              <FixWorkflow
                domainId={domainId}
                domainName={d.domainName}
                zoneName={d.zone.zoneName}
              />
            </div>
          )}
          <CloudflareHistory domainId={domainId} />
        </div>
      )}
      {disconnect.error && (
        <p role="alert" className="mt-2 text-[13px] text-error">
          {errText(disconnect.error, 'Could not disconnect.')}
        </p>
      )}
      <ConfirmDialog
        open={confirmDisconnect}
        title="Disconnect Cloudflare?"
        description="The stored API token is deleted and this workspace's zone selections are cleared. DNS records in Cloudflare are not changed, and your change history is kept."
        confirmLabel="Disconnect"
        isPending={disconnect.isPending}
        onConfirm={() => disconnect.mutate()}
        onCancel={() => setConfirmDisconnect(false)}
      />
    </Card>
  );
}
