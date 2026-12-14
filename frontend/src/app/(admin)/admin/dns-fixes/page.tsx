'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  adminCloseDnsFix,
  adminFetchDnsFixes,
  adminProposeDnsFix,
  type CloudflareAction,
  type FixProposal,
} from '@/features/pro/api/pro.api';
import { ChangeList } from '@/features/pro/components/fix-proposals';
import { Input, Select } from '@/components/ui/field';

const field =
  'w-auto rounded-md border border-outline bg-surface px-2 py-1.5 text-body-sm';

function Row({ p }: Readonly<{ p: FixProposal }>) {
  const qc = useQueryClient();
  const [action, setAction] = useState<CloudflareAction>('SPF_USE_HOSTED');
  const [service, setService] = useState('google');
  const [note, setNote] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin-dns-fixes'] });
  const propose = useMutation({
    mutationFn: () =>
      adminProposeDnsFix(p.id, {
        action,
        service: action === 'SPF_ADD_SERVICE' ? service : undefined,
      }),
    onSuccess: refresh,
  });
  const close = useMutation({
    mutationFn: () => adminCloseDnsFix(p.id, note.trim()),
    onSuccess: refresh,
  });
  const open = p.status === 'REQUESTED' || p.status === 'PROPOSED';
  const err = propose.error ?? close.error;
  return (
    <Card className="p-4 text-body-sm">
      <p className="font-semibold">
        {p.domain} <span className="font-normal text-on-surface-muted">({p.workspaceName} · {p.requestedBy})</span>
      </p>
      <p className="text-on-surface-muted">
        {p.status} · {new Date(p.createdAt).toLocaleString()}
      </p>
      {p.requestNote && <p className="mt-1">“{p.requestNote}”</p>}
      {p.changes && <ChangeList changes={p.changes} />}
      {p.resultNote && <p className="mt-1 text-on-surface-muted">{p.resultNote}</p>}
      {open && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Select aria-label="Fix action" className={field} value={action} onChange={(e) => setAction(e.target.value as CloudflareAction)}>
            <option value="SPF_USE_HOSTED">Use hosted SPF</option>
            <option value="DMARC_USE_HOSTED">Use hosted DMARC</option>
            <option value="SPF_ADD_SERVICE">Add sending service to SPF</option>
          </Select>
          {action === 'SPF_ADD_SERVICE' && (
            <Select aria-label="Sending service" className={field} value={service} onChange={(e) => setService(e.target.value)}>
              {['google', 'microsoft365', 'sendgrid', 'mailchimp', 'amazonses', 'mailgun', 'postmark', 'zoho', 'shopify'].map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </Select>
          )}
          <Button size="sm" disabled={propose.isPending} onClick={() => propose.mutate()}>
            {p.status === 'PROPOSED' ? 'Revise proposal' : 'Propose fix'}
          </Button>
          <Input aria-label="Closing note" className={`${field} min-w-[12rem]`} placeholder="Note (optional)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          <Button size="sm" variant="secondary" disabled={close.isPending} onClick={() => close.mutate()}>
            Close (handled manually)
          </Button>
        </div>
      )}
      {err && (
        <p role="alert" className="mt-2 text-error">
          {err instanceof Error ? err.message : 'Action failed.'}
        </p>
      )}
    </Card>
  );
}

export default function AdminDnsFixesPage() {
  const q = useQuery({
    queryKey: ['admin-dns-fixes'],
    queryFn: () => adminFetchDnsFixes(),
  });
  return (
    <div className="space-y-3">
      <p className="text-body-sm text-on-surface-muted">
        Customer help requests. A proposal never changes DNS: the customer’s
        owner or admin must approve it. Staff cannot see Cloudflare tokens.
      </p>
      {q.isLoading && <p role="status" className="text-body-sm">Loading…</p>}
      {q.error && <p role="alert" className="text-body-sm text-error">Unable to load requests.</p>}
      {q.data?.length === 0 && <p className="text-body-sm text-on-surface-muted">No requests.</p>}
      {q.data?.map((p) => <Row key={p.id} p={p} />)}
    </div>
  );
}
