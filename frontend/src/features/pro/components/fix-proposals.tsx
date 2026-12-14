'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  decideFixProposal,
  fetchFixProposals,
  requestDnsHelp,
  type FixProposal,
} from '@/features/pro/api/pro.api';

const errText = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message : fallback;

const STATUS_TEXT: Record<FixProposal['status'], string> = {
  REQUESTED: 'Waiting for our team',
  PROPOSED: 'Waiting for your approval',
  APPLIED: 'Applied',
  REJECTED: 'Rejected',
  EXPIRED: 'Expired',
  FAILED: 'Could not be applied',
  CLOSED: 'Closed',
};

export function ChangeList({
  changes,
}: Readonly<{ changes: NonNullable<FixProposal['changes']> }>) {
  return (
    <>
      {changes.map((c) => (
        <div key={`${c.type}-${c.name}`} className="mt-2 font-mono text-caption">
          <p>
            {c.op.toUpperCase()} {c.type} {c.name}
          </p>
          {c.before && <p className="text-error">− {c.before}</p>}
          <p className="text-success">+ {c.after}</p>
        </div>
      ))}
    </>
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
  const send = useMutation({
    mutationFn: () => requestDnsHelp(domainId, note.trim()),
    onSuccess: async () => {
      setSent(true);
      setNote('');
      await qc.invalidateQueries({ queryKey: ['fix-proposals', workspaceId] });
    },
  });
  return (
    <Card data-testid="request-help-card">
      <h2 className="text-h3 font-semibold">Need a hand?</h2>
      <p className="mt-1 text-body-sm text-on-surface-muted">
        Ask our team to look at this domain. We will propose an exact DNS
        change. Nothing is changed until a workspace owner or admin approves
        it.
      </p>
      <textarea
        aria-label="What do you need help with?"
        className="mt-3 w-full rounded-md border border-outline bg-surface px-3 py-2 text-body-sm"
        rows={2}
        maxLength={500}
        placeholder="Optional: what is going wrong?"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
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
        <p role="status" className="mt-2 text-body-sm text-success">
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
}: Readonly<{ workspaceId: string; canDecide: boolean }>) {
  const qc = useQueryClient();
  const key = ['fix-proposals', workspaceId];
  const list = useQuery({
    queryKey: key,
    queryFn: () => fetchFixProposals(workspaceId),
  });
  const decide = useMutation({
    mutationFn: (v: { id: string; decision: 'approve' | 'reject' }) =>
      decideFixProposal(workspaceId, v.id, v.decision),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
  const items = list.data ?? [];
  return (
    <Card data-testid="fix-proposals-card">
      <h2 className="text-h3 font-semibold">Help requests and proposed fixes</h2>
      {list.isLoading && (
        <p className="mt-2 text-body-sm text-on-surface-muted">Loading…</p>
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
                <p className="mt-2">Only these records will change:</p>
                <ChangeList changes={p.changes} />
                {p.expiresAt && (
                  <p className="mt-2 text-caption text-on-surface-muted">
                    Valid until {new Date(p.expiresAt).toLocaleDateString()}.
                  </p>
                )}
                {canDecide ? (
                  <div className="mt-2 flex gap-2">
                    <Button
                      size="sm"
                      disabled={decide.isPending}
                      onClick={() => decide.mutate({ id: p.id, decision: 'approve' })}
                    >
                      Approve and apply
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={decide.isPending}
                      onClick={() => decide.mutate({ id: p.id, decision: 'reject' })}
                    >
                      Reject
                    </Button>
                  </div>
                ) : (
                  <p className="mt-2 text-caption text-on-surface-muted">
                    A workspace owner or admin must approve this.
                  </p>
                )}
              </>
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
