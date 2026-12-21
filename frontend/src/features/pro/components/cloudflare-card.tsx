'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Select } from '@/components/ui/field';
import { SkeletonRows } from '@/components/ui/skeleton';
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
  rollbackCloudflareChange,
  selectCloudflareZone,
  startCloudflareOAuth,
} from '@/features/pro/api/pro.api';
import type {
  CloudflareApplyResult,
  CloudflareChangeStatus,
  CloudflareConnection,
  CloudflareFixOption,
  CloudflarePlan,
} from '@/features/pro/api/pro.api';
import { useCreateUserScanMutation } from '@/features/scanner/hooks/use-public-scan';
import { ApiError } from '@/lib/api/client';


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
  VERIFIED: 'Done',
  VERIFICATION_PENDING: 'Saved, still spreading',
  FAILED: "Didn't work",
  PENDING: 'In progress',
  UNCHANGED: 'Already set up',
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
      className={`inline-block rounded-full px-2 py-0.5 text-caption font-medium ${STATUS_CLASS[status]}`}
    >
      {STATUS_LABEL[status]}
    </span>
  );
}

const ACTION_NAME: Record<string, string> = {
  SPF_ADD_SERVICE: 'Allow a sending service',
  SPF_USE_HOSTED: 'Managed sender list',
  DMARC_USE_HOSTED: 'Managed fake-email protection',
  DMARC_SET_POLICY: 'Fake-email protection',
  DKIM_ADD_RECORD: 'Email signing',
  CUSTOM_DNS_RECORD: 'Custom setting',
};

function changeCountText(changes: CloudflarePlan['changes']): string {
  const n = changes.filter((c) => c.op !== 'noop').length;
  return n === 1 ? '1 setting' : `${n} settings`;
}

/** The exact record changes. Always tucked behind a toggle: customers see a plain summary first. */
function TechnicalChanges({ changes }: Readonly<{ changes: CloudflarePlan['changes'] }>) {
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-caption text-on-surface-muted">
        Show technical details
      </summary>
      <ChangeDiff changes={changes} />
    </details>
  );
}

function ChangeDiff({ changes }: Readonly<{ changes: CloudflarePlan['changes'] }>) {
  return (
    <>
      {changes.map((c, i) => (
        <div
          key={`${c.op}-${c.type}-${c.name}-${i}`}
          className="mt-2 break-all font-mono text-caption"
        >
          <p>
            {c.op.toUpperCase()} {c.type} {c.name}
            {c.priority !== undefined ? ` (priority ${c.priority})` : ''}
          </p>
          {c.before && <p className="text-error">− {c.before}</p>}
          {c.after && <p className="text-pass">+ {c.after}</p>}
          {c.reason && (
            <p className="font-sans text-on-surface-muted">{c.reason}</p>
          )}
        </div>
      ))}
    </>
  );
}

/** Only ever follow an https URL handed back by our API. */
export function safeRedirectUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function ConnectForm({
  workspaceId,
  oauthAvailable,
  onConnected,
  onCancel,
}: Readonly<{
  workspaceId: string;
  oauthAvailable: boolean;
  onConnected: () => Promise<unknown>;
  onCancel?: () => void;
}>) {
  const [token, setToken] = useState('');
  const [label, setLabel] = useState('');
  const [useToken, setUseToken] = useState(!oauthAvailable);
  const name = label.trim() || undefined;
  const connect = useMutation({
    mutationFn: () => connectCloudflare(workspaceId, token.trim(), name),
    onSuccess: async () => {
      setToken('');
      setLabel('');
      await onConnected();
      onCancel?.();
    },
  });
  const oauth = useMutation({
    mutationFn: async () => {
      const { url } = await startCloudflareOAuth(workspaceId, name);
      const safe = safeRedirectUrl(url);
      if (!safe) throw new Error('Cloudflare sign-in is unavailable right now.');
      window.location.assign(safe);
    },
  });
  return (
    <div className="mt-3 space-y-3" data-testid="cloudflare-connect">
      <Input
        aria-label="Connection name (optional)"
        placeholder="Name for this connection (optional)"
        maxLength={60}
        value={label}
        onChange={(e) => setLabel(e.target.value)}
      />
      {oauthAvailable && (
        <div className="space-y-1">
          <Button
            size="sm"
            disabled={oauth.isPending}
            onClick={() => oauth.mutate()}
          >
            {oauth.isPending ? 'Opening Cloudflare…' : 'Connect with Cloudflare'}
          </Button>
          <p className="text-caption text-on-surface-muted">
            You approve access on Cloudflare. We never see your password, and
            connecting does not change any DNS record.
          </p>
          {oauth.error && (
            <p role="alert" className="text-body-sm text-error">
              {errText(oauth.error, 'Could not start Cloudflare sign-in.')}
            </p>
          )}
          {!useToken && (
            <button
              type="button"
              className="text-body-sm text-primary underline"
              onClick={() => setUseToken(true)}
            >
              Advanced: use an API token instead
            </button>
          )}
        </div>
      )}
      {useToken && (
        <div className="space-y-2">
          <p className="text-body-sm text-on-surface-muted">
            In Cloudflare, create an API token (My Profile → API Tokens) for just
            the website you want to fix, with these two permissions:{' '}
            <strong>Zone → DNS → Edit</strong> and{' '}
            <strong>Zone → Zone → Read</strong>. We store it encrypted and never
            show it again. Connecting does not change any DNS record.
          </p>
          <div className="flex flex-wrap gap-2">
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label="Cloudflare API token"
              className="min-w-[16rem] flex-1"
              placeholder="Cloudflare API token"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <Button
              size="sm"
              disabled={connect.isPending || token.trim().length < 20}
              onClick={() => connect.mutate()}
            >
              {connect.isPending ? 'Checking…' : 'Connect'}
            </Button>
          </div>
          {connect.error && (
            <p role="alert" className="text-body-sm text-error">
              {errText(connect.error, 'Could not connect.')}
            </p>
          )}
        </div>
      )}
      {onCancel && (
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      )}
    </div>
  );
}

function ZonePicker({
  domainId,
  domainName,
  connectionId,
  onSelected,
  onCancel,
}: Readonly<{
  domainId: string;
  domainName: string;
  connectionId?: string;
  onSelected: (
    result: Awaited<ReturnType<typeof selectCloudflareZone>>,
  ) => Promise<unknown>;
  onCancel?: () => void;
}>) {
  const zones = useQuery({
    queryKey: ['cloudflare-zones', domainId, connectionId ?? null],
    queryFn: () => fetchCloudflareZones(domainId, connectionId),
    retry: false,
  });
  const [chosen, setChosen] = useState('');
  const pick = chosen || zones.data?.selectedZoneId || zones.data?.zones[0]?.id || '';
  const select = useMutation({
    mutationFn: () => selectCloudflareZone(domainId, pick, connectionId),
    onSuccess: onSelected,
  });
  return (
    <div className="mt-3 space-y-2" data-testid="cloudflare-zone-picker">
      <p className="text-body-sm">
        Pick your website (<strong>{domainName}</strong>) from your Cloudflare
        account. We check that it really is this domain.
      </p>
      {zones.isLoading && (
        <SkeletonRows rows={1} label="Loading zones" />
      )}
      {zones.error && (
        <p role="alert" className="text-body-sm text-error">
          {errText(zones.error, 'We couldn’t load your Cloudflare websites. Please try again.')}
        </p>
      )}
      {zones.data && zones.data.zones.length === 0 && (
        <p role="alert" className="text-body-sm text-error">
          We couldn’t find {domainName} in this Cloudflare account (we looked
          at {zones.data.accessibleZones}). Check you connected the right
          Cloudflare account.
        </p>
      )}
      {zones.data && zones.data.accessibleZones > 1 && (
        <p className="text-caption text-on-surface-muted">
          This connection can access {zones.data.accessibleZones} zones. For
          safety, it’s best to limit it to just this website.
        </p>
      )}
      {zones.data && zones.data.zones.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Cloudflare website"
            className="w-auto"
            value={pick}
            onChange={(e) => setChosen(e.target.value)}
          >
            {zones.data.zones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.name}
                {z.status && z.status !== 'active' ? ` (${z.status})` : ''}
              </option>
            ))}
          </Select>
          <Button
            size="sm"
            disabled={select.isPending || !pick}
            onClick={() => select.mutate()}
          >
            {select.isPending ? 'Checking…' : 'Use this website'}
          </Button>
          {onCancel && (
            <Button size="sm" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          )}
        </div>
      )}
      {select.error && (
        <p role="alert" className="text-body-sm text-error">
          {errText(select.error, 'We couldn’t use that website. Please try again.')}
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
        <SkeletonRows rows={2} label="Loading fixes" />
      )}
      {fixes.error && (
        <p role="alert" className="text-body-sm text-error">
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
                  <p className="text-body-sm font-semibold">
                    {fix.title}{' '}
                    {fix.recommended && (
                      <span className="ml-1 rounded-full bg-warn-container px-2 py-0.5 text-caption font-medium text-on-warn-container">
                        Recommended
                      </span>
                    )}
                  </p>
                  <p className="text-caption text-on-surface-muted">
                    {fix.description}
                  </p>
                  {!fix.available && fix.unavailableReason && (
                    <p className="mt-1 text-caption text-on-surface-muted">
                      {fix.unavailableReason}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {fix.needsService && (
                    <Select
                      aria-label="Sending service"
                      className="w-auto"
                      value={service}
                      onChange={(e) => setService(e.target.value)}
                    >
                      {fixes.data.services.map((s) => (
                        <option key={s.key} value={s.key}>
                          {s.label}
                        </option>
                      ))}
                    </Select>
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
                      : 'Show me the change'}
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {previewMut.error && (
        <p role="alert" className="text-body-sm text-error">
          {errText(previewMut.error, 'We couldn’t prepare this change. Please try again.')}
        </p>
      )}

      {preview && (
        <div
          className="rounded border border-outline-subtle p-3"
          data-testid="cloudflare-plan"
        >
          {preview.plan.blocked ? (
            <p role="alert" className="text-body-sm text-error">
              {preview.plan.blocked}
            </p>
          ) : (
            <>
              <p className="text-body-sm font-semibold">
                We’ll change {changeCountText(preview.plan.changes)} for{' '}
                {preview.plan.zone}. Nothing else is touched.
              </p>
              <TechnicalChanges changes={preview.plan.changes} />
              {canApply ? (
                <div className="mt-3 space-y-2">
                  <label className="flex items-start gap-2 text-body-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    <span>
                      I approve this change to the settings for{' '}
                      <strong>{zoneName}</strong>. I can undo it any time.
                    </span>
                  </label>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      disabled={!confirmed || applyMut.isPending}
                      onClick={() => applyMut.mutate(preview)}
                    >
                      {applyMut.isPending
                        ? 'Applying and checking…'
                        : 'Approve and apply'}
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
                <p className="mt-2 text-body-sm text-on-surface-muted">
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
          className="rounded border border-error/30 bg-error-container p-3 text-body-sm text-on-error-container"
          data-testid="cloudflare-apply-error"
        >
          <ChangeStatusPill status="FAILED" />{' '}
          {errText(applyMut.error, 'The change didn’t go through. Nothing was changed. Please try again.')}
        </p>
      )}
      {result && (
        <div
          role="status"
          className="rounded border border-outline-subtle p-3 text-body-sm"
          data-testid="cloudflare-result"
        >
          <p>
            <ChangeStatusPill status={result.status} />{' '}
            {result.status === 'VERIFIED' &&
              'All done. Cloudflare now has the new setting.'}
            {result.status === 'UNCHANGED' &&
              'This was already set up, so nothing was changed.'}
            {result.status === 'VERIFICATION_PENDING' &&
              'Saved. We couldn’t confirm it yet. It can take up to a few hours to show everywhere. Press “Check again” in a little while.'}
          </p>
          {result.verification?.publicDns && result.status === 'VERIFIED' && (
            <p className="mt-1 text-on-surface-muted" data-testid="cloudflare-public-dns">
              {result.verification.publicDns === 'MATCHES' &&
                'Public DNS already serves the new value.'}
              {result.verification.publicDns === 'NOT_YET' &&
                'Saved. It can take up to a few hours to show everywhere, so a new scan may still show the old setting for a while.'}
              {result.verification.publicDns === 'UNKNOWN' &&
                'We couldn’t double-check this right now. It will usually show up within a few hours.'}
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
          {!scanId &&
            !rescan.isPending &&
            (result.status === 'VERIFICATION_PENDING' ||
              result.verification?.publicDns === 'NOT_YET' ||
              result.verification?.publicDns === 'UNKNOWN') && (
              <div className="mt-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    void rescan
                      .mutateAsync(domainName)
                      .then((created) => setScanId(created.scanId))
                      .catch(() => undefined);
                  }}
                >
                  Check again
                </Button>
              </div>
            )}
          {scanId && (
            <p className="mt-2">
              We’re checking again.{' '}
              <Link className="text-primary underline" href={`/dashboard/scans/${scanId}`}>
                View scan results
              </Link>
              . It can take a little while for the change to show up everywhere.
            </p>
          )}
          {rescan.isPending && (
            <p className="mt-2 text-on-surface-muted">Checking again…</p>
          )}
        </div>
      )}
    </div>
  );
}

export function CloudflareHistory({ domainId }: Readonly<{ domainId: string }>) {
  const qc = useQueryClient();
  const history = useQuery({
    queryKey: ['cloudflare-history', domainId],
    queryFn: () => fetchCloudflareHistory(domainId),
  });
  const [rollbackId, setRollbackId] = useState<string | null>(null);
  const rollbackItem = history.data?.find((h) => h.id === rollbackId) ?? null;
  const rollback = useMutation({
    mutationFn: (changeId: string) => rollbackCloudflareChange(domainId, changeId),
    onSettled: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['cloudflare-history', domainId] }),
        qc.invalidateQueries({ queryKey: ['cloudflare-fixes', domainId] }),
        qc.invalidateQueries({ queryKey: ['domains'] }),
      ]);
    },
    onSuccess: () => setRollbackId(null),
  });
  if (history.isLoading) return null;
  return (
    <div className="mt-4" data-testid="cloudflare-history">
      <h3 className="text-body font-semibold">Changes made for you</h3>
      {history.error && (
        <p role="alert" className="mt-1 text-body-sm text-error">
          {errText(history.error, 'We couldn’t load your changes. Please try again.')}
        </p>
      )}
      {history.data && history.data.length === 0 && (
        <p className="mt-1 text-body-sm text-on-surface-muted">
          No changes have been made through Cloudflare yet.
        </p>
      )}
      {history.data && history.data.length > 0 && (
        <ul className="mt-2 space-y-2">
          {history.data.map((h) => (
            <li
              key={h.id}
              className="rounded border border-outline-subtle p-2 text-caption"
            >
              <p className="flex flex-wrap items-center gap-2">
                <ChangeStatusPill status={h.status} />
                <span className="font-medium">
                  {h.isRollback ? 'Undo' : (ACTION_NAME[h.action] ?? 'Change')}
                </span>
                {h.revertedAt && (
                  <span
                    data-testid="cloudflare-rolled-back"
                    className="rounded-full bg-surface-variant px-2 py-0.5 font-medium"
                  >
                    Undone
                  </span>
                )}
                <span className="text-on-surface-muted">
                  {new Date(h.createdAt).toLocaleString()} · {h.appliedBy}
                  {h.viaProposal ? ' · approved from a suggestion by our team' : ''}
                </span>
              </p>
              <TechnicalChanges changes={h.changes} />
              {h.error && (
                <p className="mt-1 text-on-surface-muted">{h.error}</p>
              )}
              {h.canRollback && (
                <div className="mt-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={rollback.isPending}
                    onClick={() => {
                      rollback.reset();
                      setRollbackId(h.id);
                    }}
                  >
                    Undo
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {rollback.error && !rollbackItem && (
        <p role="alert" className="mt-2 text-body-sm text-error">
          {errText(rollback.error, 'We couldn’t undo this change. Please try again.')}
        </p>
      )}
      <ConfirmDialog
        open={rollbackItem !== null}
        title="Undo this change?"
        description={
          rollback.error
            ? errText(rollback.error, 'We couldn’t undo this change. Please try again.')
            : 'We’ll put your settings back the way they were before this change. If they’ve been edited since, we won’t undo it, to avoid overwriting your work.'
        }
        confirmLabel="Undo change"
        isPending={rollback.isPending}
        onConfirm={() => rollbackItem && rollback.mutate(rollbackItem.id)}
        onCancel={() => setRollbackId(null)}
      />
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
  const [disconnectId, setDisconnectId] = useState<string | null>(null);
  const [addingConnection, setAddingConnection] = useState(false);
  const [pickedConnection, setPickedConnection] = useState('');
  const reload = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: key }),
      qc.invalidateQueries({ queryKey: ['cloudflare-zones', domainId] }),
      qc.invalidateQueries({ queryKey: ['cloudflare-fixes', domainId] }),
      qc.invalidateQueries({ queryKey: ['cloudflare', workspaceId] }),
    ]);
  const disconnect = useMutation({
    mutationFn: (connectionId: string | undefined) =>
      disconnectCloudflare(workspaceId, connectionId),
    onSuccess: async () => {
      setDisconnectId(null);
      setChangingZone(false);
      await reload();
    },
  });
  if (!canManage) return null;
  const d = state.data;
  const conns: CloudflareConnection[] = d?.connections ?? [];
  const activeConnId =
    d?.connectionId ?? (pickedConnection || conns[0]?.id) ?? undefined;
  const disconnecting = conns.find((c) => c.id === disconnectId);
  return (
    <Card data-testid="cloudflare-card">
      <h2 className="text-h3 font-semibold">Apply with Cloudflare</h2>
      {state.isLoading && (
        <div className="mt-2"><SkeletonRows rows={1} label="Loading" /></div>
      )}
      {state.error && (
        <p role="alert" className="mt-2 text-body-sm text-error">
          {errText(state.error, 'Could not load the Cloudflare connection.')}
        </p>
      )}
      {d && !d.configured && (
        <p className="mt-2 text-body-sm text-on-surface-muted">
          Cloudflare connection isn’t available right now. Please contact support.
        </p>
      )}
      {d && d.configured && !d.domainVerified && (
        <p className="mt-2 text-body-sm text-on-surface-muted">
          Confirm you own {d.domainName} first. We only change settings for
          domains you’ve confirmed.{' '}
          <Link className="font-semibold text-primary underline" href={`/dashboard/domains/${domainId}`}>
            Confirm this domain
          </Link>
        </p>
      )}
      {d && d.configured && d.domainVerified && !d.connected && (
        <ConnectForm
          workspaceId={workspaceId}
          oauthAvailable={d.oauthAvailable}
          onConnected={reload}
        />
      )}
      {d && d.configured && d.domainVerified && d.connected && (
        <div className="mt-3 text-body-sm">
          <p data-testid="cloudflare-connection-status">
            <span className="rounded-full bg-pass-container px-2 py-0.5 text-caption font-medium text-on-pass-container">
              Connected
            </span>{' '}
            {d.connectionLabel ? `${d.connectionLabel} · ` : ''}
            {d.tokenLast4 ? `API token ending ${d.tokenLast4}` : 'signed in with Cloudflare'}
            {d.zone && (
              <>
                {' · zone '}
                <strong>{d.zone.zoneName}</strong>
              </>
            )}
            {' · '}
            {d.zone && (
              <button
                type="button"
                className="inline-flex min-h-11 items-center px-1 text-primary underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-sm"
                onClick={() => setChangingZone((v) => !v)}
              >
                Change zone
              </button>
            )}
            {d.zone && ' · '}
            <button
              type="button"
              className="inline-flex min-h-11 items-center px-1 text-primary underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-sm"
              onClick={() => setDisconnectId(activeConnId ?? '')}
            >
              Disconnect
            </button>
          </p>
          {(conns.length > 1 || addingConnection) && (
            <ul className="mt-2 space-y-1" data-testid="cloudflare-connections">
              {conns.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2 text-caption">
                  <span className="font-medium">{c.label}</span>
                  <span className="text-on-surface-muted">
                    {c.authType === 'OAUTH'
                      ? 'OAuth'
                      : `API token ending ${c.tokenLast4 ?? '····'}`}
                  </span>
                  <button
                    type="button"
                    className="inline-flex min-h-11 items-center px-1 text-primary underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-sm"
                    onClick={() => setDisconnectId(c.id)}
                  >
                    Disconnect {c.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!addingConnection && (
            <button
              type="button"
              className="mt-2 text-caption text-primary underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-sm"
              onClick={() => setAddingConnection(true)}
            >
              Add another connection
            </button>
          )}
          {addingConnection && (
            <ConnectForm
              workspaceId={workspaceId}
              oauthAvailable={d.oauthAvailable}
              onConnected={reload}
              onCancel={() => setAddingConnection(false)}
            />
          )}
          {editUnconfirmed && d.zone && (
            <p
              role="note"
              data-testid="cloudflare-edit-unconfirmed"
              className="mt-2 text-caption text-on-surface-muted"
            >
              We could see your website in Cloudflare but couldn’t confirm that this
              connection is allowed to make changes. We’ll find out when you
              approve your first change. Nothing has been changed.
            </p>
          )}
          {(!d.zone || changingZone) && conns.length > 1 && !d.connectionId && (
            <Select
              aria-label="Cloudflare connection"
              className="mt-3 w-auto"
              value={pickedConnection || conns[0]?.id}
              onChange={(e) => setPickedConnection(e.target.value)}
            >
              {conns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
          )}
          {(!d.zone || changingZone) && (
            <ZonePicker
              key={activeConnId ?? 'none'}
              domainId={domainId}
              domainName={d.domainName}
              connectionId={conns.length > 1 ? activeConnId : undefined}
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
        <p role="alert" className="mt-2 text-body-sm text-error">
          {errText(disconnect.error, 'Could not disconnect.')}
        </p>
      )}
      <ConfirmDialog
        open={disconnectId !== null}
        title={
          disconnecting ? `Disconnect ${disconnecting.label}?` : 'Disconnect Cloudflare?'
        }
        description="We’ll forget this Cloudflare connection. Nothing in Cloudflare is changed, and your list of past changes is kept."
        confirmLabel="Disconnect"
        isPending={disconnect.isPending}
        onConfirm={() => disconnect.mutate(disconnectId || undefined)}
        onCancel={() => setDisconnectId(null)}
      />
    </Card>
  );
}
