'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Textarea } from '@/components/ui/field';
import { Alert } from '@/components/ui/alert';
import { SkeletonRows } from '@/components/ui/skeleton';
import {
  ACTION_LABEL,
  ADMIN_APPLY_CONSENT_TEXT,
  decideFixProposal,
  fetchFixProposals,
  requestDnsHelp,
  type DnsChange,
  type FixProposal,
} from '@/features/pro/api/pro.api';

type Ack = { policy: string; snapshotId: string };

/** Approve / reject buttons. DMARC enforcement shows its evidence and needs an explicit tick first. */
export function DecideControls({
  proposal,
  pending,
  onDecide,
}: Readonly<{
  proposal: FixProposal;
  pending: boolean;
  onDecide: (decision: 'approve' | 'reject', ack?: Ack) => void;
}>) {
  const [ticked, setTicked] = useState(false);
  const e = proposal.enforcement;
  return (
    <div className="mt-3" data-testid={e ? 'dmarc-enforcement-approval' : undefined}>
      {e && (
        <div className="mb-3 rounded border border-outline-subtle bg-surface-muted p-3">
          <p className="font-semibold">
            {e.policy === 'reject'
              ? 'Start blocking fake emails'
              : 'Start sending suspicious mail to spam'}
          </p>
          <p className="mt-1 text-on-surface-muted">
            Gmail, Outlook and others will{' '}
            {e.policy === 'reject'
              ? 'refuse emails pretending to be from your domain'
              : 'send emails pretending to be from your domain to spam'}
            . Our readiness check was{' '}
            <strong>{e.readinessStatus.replaceAll('_', ' ').toLowerCase()}</strong>{' '}
            on {new Date(e.computedAt).toLocaleDateString('en-GB')}, based on the
            daily summaries we received. If one of your genuine senders isn’t set
            up correctly, its emails could be affected too.
          </p>
          <label className="mt-2 flex items-start gap-2">
            <input
              type="checkbox"
              checked={ticked}
              onChange={(ev) => setTicked(ev.target.checked)}
            />
            <span>
              I’ve reviewed this and I approve{' '}
              {e.policy === 'reject' ? 'blocking fake emails' : 'sending suspicious mail to spam'}{' '}
              for {proposal.domain}.
            </span>
          </label>
        </div>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={pending || (!!e && !ticked)}
          onClick={() =>
            onDecide(
              'approve',
              e ? { policy: e.policy, snapshotId: e.snapshotId } : undefined,
            )
          }
        >
          {e ? (e.policy === 'reject' ? 'Start blocking fake emails' : 'Send suspicious mail to spam') : 'Approve and apply'}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={pending}
          onClick={() => onDecide('reject')}
        >
          Reject
        </Button>
      </div>
    </div>
  );
}

const errText = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message : fallback;

const STATUS_TEXT: Record<FixProposal['status'], string> = {
  REQUESTED: 'Waiting for our team',
  PROPOSED: 'Waiting for your approval',
  APPLIED: 'Applied',
  REJECTED: 'Rejected',
  EXPIRED: 'Expired',
  FAILED: 'Didn’t go through. Nothing was changed',
  CLOSED: 'Closed',
};

/** Exact before/after of each record a change touches. */
export function ChangeList({
  changes,
}: Readonly<{ changes: readonly DnsChange[] }>) {
  return (
    <>
      {changes.map((c, i) => (
        <div
          key={`${c.op}-${c.type}-${c.name}-${i}`}
          className="mt-2 break-all font-mono text-caption"
          data-testid="change-diff"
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

const DAY_MS = 86_400_000;

/** "expires in 3 days" / "expires today" / "expired", plus the date itself. */
export function expiryText(expiresAt: string, now = Date.now()): string {
  const when = new Date(expiresAt);
  const days = Math.ceil((when.getTime() - now) / DAY_MS);
  const rel =
    when.getTime() <= now
      ? 'expired'
      : days <= 1
        ? 'expires today'
        : `expires in ${days} days`;
  return `${rel} (${when.toLocaleString()})`;
}

/**
 * Prominent notice for fixes our team proposed that wait for an owner/admin.
 * Nothing changes until they approve; each proposal shows its exact diff and
 * its deadline.
 */
export function PendingFixesBanner({
  workspaceId,
  canDecide,
  domainId,
}: Readonly<{
  workspaceId: string;
  canDecide: boolean;
  /** Only show proposals for this domain. */
  domainId?: string;
}>) {
  const qc = useQueryClient();
  const key = ['fix-proposals', workspaceId];
  const list = useQuery({
    queryKey: key,
    queryFn: () => fetchFixProposals(workspaceId),
  });
  const decide = useMutation({
    mutationFn: (v: { id: string; decision: 'approve' | 'reject'; ack?: Ack }) =>
      decideFixProposal(workspaceId, v.id, v.decision, v.ack),
    onSettled: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: key }),
        qc.invalidateQueries({ queryKey: ['cloudflare-history'] }),
        qc.invalidateQueries({ queryKey: ['domains'] }),
      ]);
    },
  });
  const waiting = (list.data ?? []).filter(
    (p) =>
      p.status === 'PROPOSED' &&
      (!domainId || p.domainId === domainId) &&
      (!p.expiresAt || new Date(p.expiresAt).getTime() > Date.now()),
  );
  if (waiting.length === 0) return null;
  return (
    <div data-testid="pending-fixes-banner">
    <Alert
      variant="warning"
      title={
        waiting.length === 1
          ? 'A fix is waiting for your approval'
          : `${waiting.length} fixes are waiting for your approval`
      }
    >
      <p className="text-body-sm">
        Our team suggested {waiting.length === 1 ? 'a change' : 'changes'} to your
        domain settings. Nothing is changed until a workspace owner or admin
        approves.
      </p>
      <ul className="mt-2 space-y-3">
        {waiting.map((p) => (
          <li
            key={p.id}
            className="rounded border border-outline-subtle bg-surface p-3 text-body-sm"
            data-testid="pending-fix"
          >
            <p className="font-semibold">
              {p.domain}
              {p.action ? ` — ${ACTION_LABEL[p.action]}` : ''}
            </p>
            {p.expiresAt && (
              <p className="text-caption text-on-surface-muted">
                This proposal {expiryText(p.expiresAt)}.
              </p>
            )}
            <p className="mt-2">Only the settings below will change.</p>
            {p.changes && (
              <details className="mt-1">
                <summary className="cursor-pointer text-caption text-on-surface-muted">
                  Show technical details
                </summary>
                <ChangeList changes={p.changes} />
              </details>
            )}
            {canDecide ? (
              <DecideControls
                proposal={p}
                pending={decide.isPending}
                onDecide={(decision, ack) =>
                  decide.mutate({ id: p.id, decision, ack })
                }
              />
            ) : (
              <p className="mt-2 text-caption text-on-surface-muted">
                Ask a workspace owner or admin to review and approve this.
              </p>
            )}
          </li>
        ))}
      </ul>
      {decide.error && (
        <p role="alert" className="mt-2 text-body-sm text-error">
          {errText(decide.error, 'Could not complete that.')}
        </p>
      )}
    </Alert>
    </div>
  );
}

/** "Request our help" button + note. MEMBER and above. */
export function RequestHelpCard({
  workspaceId,
  domainId,
}: Readonly<{ workspaceId: string; domainId: string }>) {
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const [sent, setSent] = useState(false);
  const [allowApply, setAllowApply] = useState(false);
  const send = useMutation({
    mutationFn: () => requestDnsHelp(domainId, note.trim(), allowApply),
    onSuccess: async () => {
      setSent(true);
      setNote('');
      setAllowApply(false);
      await qc.invalidateQueries({ queryKey: ['fix-proposals', workspaceId] });
    },
  });
  return (
    <Card data-testid="request-help-card">
      <h2 className="text-h3 font-semibold">Need a hand?</h2>
      <p className="mt-1 text-body-sm text-on-surface-muted">
        Ask our team to look at this domain. We’ll suggest an exact change.
        Unless you tick the box below, nothing is changed until a workspace
        owner or admin approves it.
      </p>
      <label
        htmlFor={`help-note-${domainId}`}
        className="mt-3 block text-body-sm font-medium text-on-surface"
      >
        What do you need help with?
      </label>
      <Textarea
        id={`help-note-${domainId}`}
        className="mt-1 w-full text-body-sm"
        rows={2}
        maxLength={500}
        placeholder="Optional: what is going wrong?"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <label className="mt-3 flex items-start gap-2 text-body-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={allowApply}
          onChange={(e) => setAllowApply(e.target.checked)}
          data-testid="allow-admin-apply"
        />
        <span>
          {ADMIN_APPLY_CONSENT_TEXT}
          <span className="block text-caption text-on-surface-muted">
            Optional, and only a workspace owner can tick this. We preview the exact change first, record it in your DNS
            history, and you can roll it back.
          </span>
        </span>
      </label>
      <Button
        size="sm"
        className="mt-2"
        disabled={send.isPending}
        onClick={() => send.mutate()}
      >
        Request our help
      </Button>
      {send.error && (
        <p role="alert" className="mt-2 text-body-sm text-error">
          {errText(send.error, 'Could not send the request.')}
        </p>
      )}
      {sent && (
        <p role="status" className="mt-2 text-body-sm text-pass">
          Request sent. We will propose a fix, and you will be notified.
        </p>
      )}
    </Card>
  );
}

/** Proposed fixes for the workspace; owners/admins can approve or reject. */
export function FixProposalsCard({
  workspaceId,
  canDecide,
  hideProposed = false,
}: Readonly<{
  workspaceId: string;
  canDecide: boolean;
  /** Proposals waiting for approval are already shown by a PendingFixesBanner. */
  hideProposed?: boolean;
}>) {
  const qc = useQueryClient();
  const key = ['fix-proposals', workspaceId];
  const list = useQuery({
    queryKey: key,
    queryFn: () => fetchFixProposals(workspaceId),
  });
  const decide = useMutation({
    mutationFn: (v: { id: string; decision: 'approve' | 'reject'; ack?: Ack }) =>
      decideFixProposal(workspaceId, v.id, v.decision, v.ack),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
  const items = (list.data ?? []).filter(
    (p) => !hideProposed || p.status !== 'PROPOSED',
  );
  return (
    <Card data-testid="fix-proposals-card" id="fix-proposals">
      <h2 className="text-h3 font-semibold">Help requests and suggested fixes</h2>
      {list.isLoading && (
        <div className="mt-3">
          <SkeletonRows rows={2} label="Loading requests" />
        </div>
      )}
      {!list.isLoading && items.length === 0 && (
        <p className="mt-2 text-body-sm text-on-surface-muted">
          No requests yet.
        </p>
      )}
      <ul className="mt-2 space-y-3">
        {items.map((p) => (
          <li key={p.id} className="rounded border border-outline-subtle p-3 text-body-sm">
            <p className="font-semibold">
              {p.domain} — {STATUS_TEXT[p.status]}
            </p>
            {p.requestNote && (
              <p className="text-on-surface-muted">“{p.requestNote}”</p>
            )}
            {p.status === 'PROPOSED' && p.changes && (
              <>
                <p className="mt-2">Only the settings below will change.</p>
                <details className="mt-1">
                  <summary className="cursor-pointer text-caption text-on-surface-muted">
                    Show technical details
                  </summary>
                  <ChangeList changes={p.changes} />
                </details>
                {p.expiresAt && (
                  <p className="mt-2 text-caption text-on-surface-muted">
                    This proposal {expiryText(p.expiresAt)}.
                  </p>
                )}
                {canDecide ? (
                  <DecideControls
                    proposal={p}
                    pending={decide.isPending}
                    onDecide={(decision, ack) =>
                      decide.mutate({ id: p.id, decision, ack })
                    }
                  />
                ) : (
                  <p className="mt-2 text-caption text-on-surface-muted">
                    A workspace owner or admin must approve this.
                  </p>
                )}
              </>
            )}
            {p.status === 'APPLIED' && p.appliedByStaff && (
              <div data-testid="applied-by-staff">
                <p className="mt-1 text-on-surface-muted">
                  Applied by Sendora staff under your authorisation
                  {p.appliedAt
                    ? ` on ${new Date(p.appliedAt).toLocaleString()}`
                    : ''}
                  . You can undo it from the list of changes on this page.
                </p>
                {p.changes && <ChangeList changes={p.changes} />}
              </div>
            )}
            {p.status === 'REQUESTED' && p.adminApplyAuthorized && (
              <p className="mt-1 text-caption text-on-surface-muted">
                You authorised our team to apply the fix directly.
              </p>
            )}
            {p.resultNote && (
              <p className="mt-1 text-on-surface-muted">{p.resultNote}</p>
            )}
          </li>
        ))}
      </ul>
      {decide.error && (
        <p role="alert" className="mt-2 text-body-sm text-error">
          {errText(decide.error, 'Could not complete that.')}
        </p>
      )}
    </Card>
  );
}
