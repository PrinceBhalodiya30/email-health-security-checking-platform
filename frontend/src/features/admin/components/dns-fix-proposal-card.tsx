'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input, Select } from '@/components/ui/field';
import {
  ACTION_LABEL,
  adminApplyDnsFix,
  adminCloseDnsFix,
  adminPreviewDnsFix,
  adminProposeDnsFix,
  type AdminDnsFix,
  type CloudflareAction,
  type CloudflarePlan,
  type FixParams,
} from '@/features/pro/api/pro.api';
import { ChangeList } from '@/features/pro/components/fix-proposals';

const field =
  'w-auto rounded-md border border-outline bg-surface px-2 py-1.5 text-body-sm';

const SERVICES = [
  'google',
  'microsoft365',
  'sendgrid',
  'mailchimp',
  'amazonses',
  'mailgun',
  'postmark',
  'zoho',
  'shopify',
];

const msg = (e: unknown) =>
  e instanceof Error && e.message ? e.message : 'Action failed.';

function buildDkimBody(f: {
  selector: string;
  recordType: NonNullable<FixParams['recordType']>;
  value: string;
}): ({ action: CloudflareAction } & FixParams) | null {
  if (!f.selector.trim() || !f.value.trim()) return null;
  return {
    action: 'DKIM_ADD_RECORD',
    selector: f.selector.trim(),
    recordType: f.recordType === 'CNAME' ? 'CNAME' : 'TXT',
    value: f.value.trim(),
  };
}

function buildCustomRecordBody(f: {
  recordType: NonNullable<FixParams['recordType']>;
  name: string;
  value: string;
  priority: string;
}): ({ action: CloudflareAction } & FixParams) | null {
  if (!f.name.trim() || !f.value.trim()) return null;
  const priority = f.priority.trim() ? Number(f.priority) : undefined;
  const invalidMx =
    f.recordType === 'MX' &&
    priority !== undefined &&
    !(Number.isInteger(priority) && priority >= 0 && priority <= 65535);
  if (invalidMx) return null;
  return {
    action: 'CUSTOM_DNS_RECORD',
    recordType: f.recordType,
    name: f.name.trim(),
    value: f.value.trim(),
    ...(f.recordType === 'MX' && priority !== undefined ? { priority } : {}),
  };
}

/** Build the request body for the chosen action; null when incomplete. */
function buildBody(
  action: CloudflareAction,
  f: {
    service: string;
    policy: NonNullable<FixParams['policy']>;
    rua: string;
    selector: string;
    recordType: NonNullable<FixParams['recordType']>;
    name: string;
    value: string;
    priority: string;
  },
): ({ action: CloudflareAction; service?: string } & FixParams) | null {
  const rua = f.rua.trim() || undefined;
  switch (action) {
    case 'SPF_USE_HOSTED':
    case 'DMARC_USE_HOSTED':
      return { action };
    case 'SPF_ADD_SERVICE':
      return { action, service: f.service };
    case 'DMARC_SET_POLICY':
      return { action, policy: f.policy, rua };
    case 'DKIM_ADD_RECORD':
      return buildDkimBody(f);
    case 'CUSTOM_DNS_RECORD':
      return buildCustomRecordBody(f);
  }
}

const BILLING_LABEL = {
  DFY: 'Done for You (paid)',
  INACTIVE: 'Done for You job closed or unpaid',
  UNLINKED: 'No paid Done for You order',
} as const;

function BillingBadge({ p }: Readonly<{ p: AdminDnsFix }>) {
  const paid = p.billing === 'DFY';
  return (
    <p className="mt-2 text-caption" data-testid="dns-fix-billing">
      <span
        className={
          paid
            ? 'rounded bg-pass-container px-2 py-0.5 font-semibold text-on-pass-container'
            : 'rounded bg-warn-container px-2 py-0.5 font-semibold text-on-warn-container'
        }
      >
        {BILLING_LABEL[p.billing]}
      </span>
      {p.serviceJobId && (
        <>
          {' · '}job {p.jobStatus ?? '—'}, order {p.orderStatus ?? '—'}
        </>
      )}
      {!paid && (
        <span className="block text-on-surface-muted">
          Staff cannot propose or apply for this request until the customer
          orders Done for You. Close it with a note, or leave it open.
        </span>
      )}
    </p>
  );
}

function EnforcementNote({ p }: Readonly<{ p: AdminDnsFix }>) {
  if (!p.enforcement) return null;
  return (
    <p className="mt-2 text-caption" data-testid="dns-fix-enforcement">
      Enforces DMARC <strong>p={p.enforcement.policy}</strong> (readiness:{' '}
      {p.enforcement.readinessStatus}). The customer must approve naming the
      policy and the report evidence; staff cannot apply it directly.
    </p>
  );
}

function Diagnostics({ p }: Readonly<{ p: AdminDnsFix }>) {
  const connectionSuffix = p.cloudflare.connectionLabel
    ? ` (${p.cloudflare.connectionLabel})`
    : '';
  const cloudflareLabel = p.cloudflare.connected
    ? `connected${connectionSuffix}`
    : 'not connected';
  const zoneLabel = p.cloudflare.zoneBound
    ? (p.cloudflare.zoneName ?? 'selected')
    : 'not selected';

  return (
    <div
      className="mt-2 rounded bg-surface-subtle p-3 text-caption"
      data-testid="dns-fix-diagnostics"
    >
      <BillingBadge p={p} />
      <EnforcementNote p={p} />
      <p className="mt-2">
        Domain ownership:{' '}
        <strong>{p.domainVerified ? 'verified' : 'not verified'}</strong>
        {' · '}Cloudflare: <strong>{cloudflareLabel}</strong>
        {' · '}Zone: <strong>{zoneLabel}</strong>
      </p>
      {p.scan ? (
        <>
          <p className="mt-1">
            Latest scan: {p.scan.grade ?? '—'}
            {p.scan.score !== null ? ` (${p.scan.score}/100)` : ''}
            {p.scan.scannedAt
              ? ` · ${new Date(p.scan.scannedAt).toLocaleString()}`
              : ''}
          </p>
          <ul className="mt-1 space-y-1">
            {p.scan.checks.map((c) => (
              <li key={c.type}>
                <strong>{c.type}</strong>: {c.status ?? 'NOT_ASSESSED'}
                {c.summary ? ` — ${c.summary}` : ''}
                {c.records.map((r) => (
                  <span key={`${c.type}:${r}`} className="block break-all font-mono">
                    {r}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="mt-1">No scan for this domain yet.</p>
      )}
    </div>
  );
}

/**
 * Staff DNS fix request card: shows domain/Cloudflare diagnostics and lets staff
 * preview live Cloudflare changes, propose a fix for customer approval, apply
 * directly when authorised, or close as handled manually.
 */
export function DnsFixProposalCard({
  p,
  onChanged,
}: Readonly<{ p: AdminDnsFix; onChanged?: () => void }>) {
  const qc = useQueryClient();
  const [action, setAction] = useState<CloudflareAction>('SPF_USE_HOSTED');
  const [f, setF] = useState({
    service: 'google',
    policy: 'none' as NonNullable<FixParams['policy']>,
    rua: '',
    selector: '',
    recordType: 'TXT' as NonNullable<FixParams['recordType']>,
    name: '',
    value: '',
    priority: '',
  });
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<CloudflarePlan | null>(null);
  const [confirmApply, setConfirmApply] = useState(false);
  const applyBtnRef = useRef<HTMLButtonElement>(null);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);
  const restoreApplyFocus = useRef(false);
  useEffect(() => {
    if (confirmApply) {
      confirmBtnRef.current?.focus();
    } else if (restoreApplyFocus.current) {
      restoreApplyFocus.current = false;
      applyBtnRef.current?.focus();
    }
  }, [confirmApply]);
  const cancelApply = () => {
    restoreApplyFocus.current = true;
    setConfirmApply(false);
  };
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => {
    setF((x) => ({ ...x, [k]: v }));
    setPreview(null);
    setConfirmApply(false);
  };
  const body = buildBody(action, f);
  const mxPriorityInvalid =
    action === 'CUSTOM_DNS_RECORD' &&
    f.recordType === 'MX' &&
    f.priority.trim() !== '' &&
    !(/^\d+$/.test(f.priority.trim()) && Number(f.priority) <= 65535);
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['admin-dns-fixes'] });
    onChanged?.();
  };
  const previewMut = useMutation({
    mutationFn: () => {
      if (!body) throw new Error('Fill in the required fields first.');
      return adminPreviewDnsFix(p.id, body);
    },
    onSuccess: setPreview,
    onError: () => setPreview(null),
  });
  const propose = useMutation({
    mutationFn: () => {
      if (!body) throw new Error('Fill in the required fields first.');
      return adminProposeDnsFix(p.id, body);
    },
    onSuccess: async () => {
      setPreview(null);
      await refresh();
    },
  });
  const apply = useMutation({
    mutationFn: () => {
      if (!body || !preview) throw new Error('Preview the change first.');
      return adminApplyDnsFix(p.id, body, preview.changes);
    },
    onSuccess: async () => {
      setPreview(null);
      setConfirmApply(false);
      await refresh();
    },
    onError: () => setConfirmApply(false),
  });
  const [confirmClose, setConfirmClose] = useState(false);
  const close = useMutation({
    mutationFn: () => adminCloseDnsFix(p.id, note.trim()),
    onSuccess: refresh,
  });
  const open = p.status === 'REQUESTED' || p.status === 'PROPOSED';
  const err = previewMut.error ?? propose.error ?? apply.error ?? close.error;
  const canPropose =
    preview !== null &&
    !preview.blocked &&
    preview.changes.some((c) => c.op !== 'noop');
  const authTimestamp = p.adminApplyAuthorizedAt
    ? ` (${new Date(p.adminApplyAuthorizedAt).toLocaleString()})`
    : '';
  const directApplyText = p.adminApplyAuthorized
    ? `Customer authorised direct apply${authTimestamp}.`
    : 'Customer has not authorised direct apply: propose the fix for them to approve.';
  return (
    <Card className="p-4 text-body-sm" data-testid="admin-dns-fix">
      <p className="font-semibold">
        {p.domain}{' '}
        <span className="font-normal text-on-surface-muted">
          ({p.workspaceName} · {p.requestedBy})
        </span>
      </p>
      <p className="text-on-surface-muted">
        {p.status} · {new Date(p.createdAt).toLocaleString()}
      </p>
      <p
        className="mt-1 text-caption"
        data-testid="direct-apply-status"
      >
        {directApplyText}
        {p.appliedByStaff ? ' Applied by staff.' : ''}
      </p>
      {p.requestNote && <p className="mt-1">“{p.requestNote}”</p>}
      <Diagnostics p={p} />
      {p.changes && <ChangeList changes={p.changes} />}
      {p.resultNote && (
        <p className="mt-1 text-on-surface-muted">{p.resultNote}</p>
      )}
      {open && (
        <div className="mt-3 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="Fix action"
              className={field}
              value={action}
              onChange={(e) => {
                setAction(e.target.value as CloudflareAction);
                setPreview(null);
              }}
            >
              {(Object.keys(ACTION_LABEL) as CloudflareAction[]).map((a) => (
                <option key={a} value={a}>
                  {ACTION_LABEL[a]}
                </option>
              ))}
            </Select>
            {action === 'SPF_ADD_SERVICE' && (
              <Select
                aria-label="Sending service"
                className={field}
                value={f.service}
                onChange={(e) => set('service', e.target.value)}
              >
                {SERVICES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            )}
            {action === 'DMARC_SET_POLICY' && (
              <>
                <Select
                  aria-label="DMARC policy"
                  className={field}
                  value={f.policy}
                  onChange={(e) =>
                    set('policy', e.target.value as typeof f.policy)
                  }
                >
                  <option value="none">none (monitor)</option>
                  <option value="quarantine">quarantine</option>
                  <option value="reject">reject</option>
                </Select>
                <Input
                  aria-label="Aggregate report address (rua)"
                  className={`${field} min-w-[14rem]`}
                  placeholder="rua address (optional)"
                  value={f.rua}
                  onChange={(e) => set('rua', e.target.value)}
                />
              </>
            )}
            {action === 'DKIM_ADD_RECORD' && (
              <>
                <Input
                  aria-label="DKIM selector"
                  className={`${field} w-32`}
                  placeholder="selector"
                  value={f.selector}
                  onChange={(e) => set('selector', e.target.value)}
                />
                <Select
                  aria-label="DKIM record type"
                  className={field}
                  value={f.recordType === 'CNAME' ? 'CNAME' : 'TXT'}
                  onChange={(e) =>
                    set('recordType', e.target.value as typeof f.recordType)
                  }
                >
                  <option value="TXT">TXT</option>
                  <option value="CNAME">CNAME</option>
                </Select>
                <Input
                  aria-label="DKIM record value"
                  className={`${field} min-w-[16rem] flex-1`}
                  placeholder="record value"
                  value={f.value}
                  onChange={(e) => set('value', e.target.value)}
                />
              </>
            )}
            {action === 'CUSTOM_DNS_RECORD' && (
              <>
                <Select
                  aria-label="Record type"
                  className={field}
                  value={f.recordType}
                  onChange={(e) =>
                    set('recordType', e.target.value as typeof f.recordType)
                  }
                >
                  <option value="TXT">TXT</option>
                  <option value="CNAME">CNAME</option>
                  <option value="MX">MX</option>
                </Select>
                <Input
                  aria-label="Record name"
                  className={`${field} min-w-[12rem]`}
                  placeholder="name, e.g. _mta-sts"
                  value={f.name}
                  onChange={(e) => set('name', e.target.value)}
                />
                <Input
                  aria-label="Record value"
                  className={`${field} min-w-[16rem] flex-1`}
                  placeholder="value"
                  value={f.value}
                  onChange={(e) => set('value', e.target.value)}
                />
                {f.recordType === 'MX' && (
                  <Input
                    aria-label="MX priority"
                    type="number"
                    min={0}
                    max={65535}
                    className={`${field} w-24`}
                    placeholder="priority"
                    aria-invalid={mxPriorityInvalid || undefined}
                    value={f.priority}
                    onChange={(e) => set('priority', e.target.value)}
                  />
                )}
              </>
            )}
            {mxPriorityInvalid && (
              <p role="alert" className="w-full text-caption text-error">
                MX priority must be a whole number from 0 to 65535.
              </p>
            )}
            <Button
              size="sm"
              variant="secondary"
              disabled={previewMut.isPending || !body}
              onClick={() => previewMut.mutate()}
            >
              {previewMut.isPending ? 'Reading Cloudflare…' : 'Preview changes'}
            </Button>
          </div>

          {preview && (
            <div
              className="rounded border border-outline-subtle p-3"
              data-testid="dns-fix-preview"
            >
              {preview.blocked ? (
                <p role="alert" className="text-error">
                  {preview.blocked}
                </p>
              ) : (
                <>
                  <p className="font-semibold">
                    The customer would be asked to approve these changes in{' '}
                    {preview.zone}:
                  </p>
                  <ChangeList changes={preview.changes} />
                </>
              )}
              <div className="mt-2">
                <Button
                  size="sm"
                  disabled={!canPropose || propose.isPending}
                  onClick={() => propose.mutate()}
                >
                  {p.status === 'PROPOSED' ? 'Revise proposal' : 'Propose fix'}
                </Button>
                {p.adminApplyAuthorized && !confirmApply && (
                  <Button
                    ref={applyBtnRef}
                    size="sm"
                    className="ml-2"
                    disabled={!canPropose || apply.isPending}
                    onClick={() => setConfirmApply(true)}
                  >
                    Apply Fix Now
                  </Button>
                )}
              </div>
              {p.adminApplyAuthorized && confirmApply && (
                <div
                  role="alertdialog"
                  aria-label="Confirm applying the fix"
                  className="mt-2 rounded border border-error p-3"
                  data-testid="confirm-apply"
                >
                  <p className="font-semibold">
                    Apply these exact changes to {preview.zone} now?
                  </p>
                  <p className="text-caption text-on-surface-muted">
                    This writes to the customer’s live DNS under their
                    authorisation. The customer is notified and can roll it back.
                  </p>
                  <div className="mt-2 flex gap-2">
                    <Button
                      ref={confirmBtnRef}
                      size="sm"
                      disabled={apply.isPending}
                      onClick={() => apply.mutate()}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape' && !apply.isPending) {
                          e.stopPropagation();
                          cancelApply();
                        }
                      }}
                    >
                      {apply.isPending ? 'Applying…' : 'Yes, apply now'}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={apply.isPending}
                      onClick={cancelApply}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape' && !apply.isPending) {
                          e.stopPropagation();
                          cancelApply();
                        }
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="Closing note"
              className={`${field} min-w-[12rem]`}
              placeholder="Note (optional)"
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <Button
              size="sm"
              variant="secondary"
              disabled={close.isPending}
              onClick={() => setConfirmClose(true)}
            >
              Close (handled manually)
            </Button>
            <ConfirmDialog
              open={confirmClose}
              title="Close this request?"
              description="This marks the request as handled manually and stops any further proposals. The customer is not asked to do anything else."
              confirmLabel="Close request"
              isPending={close.isPending}
              onCancel={() => setConfirmClose(false)}
              onConfirm={() => {
                setConfirmClose(false);
                close.mutate();
              }}
            />
          </div>
        </div>
      )}
      {propose.isSuccess && !err && (
        <output className="mt-2 block text-pass">
          Proposal sent. The customer has been asked to approve it.
        </output>
      )}
      {close.isSuccess && !err && (
        <output className="mt-2 block text-pass">
          Request closed.
        </output>
      )}
      {err && (
        <p role="alert" className="mt-2 text-error">
          {msg(err)}
        </p>
      )}
    </Card>
  );
}
