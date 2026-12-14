'use client';

import { useMutation } from '@tanstack/react-query';
import { Check, Copy, Link2, Loader2, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { apiRequest } from '@/lib/api/client';
import { Input } from '@/components/ui/field';

interface CreatedShareLink {
  token: string;
  path: string;
  expiresAt: string;
  expiresInDays: number;
}

/** Creates and revokes read-only 30-day links for a report saved to the workspace. */
export function ShareReportControl({ scanId }: Readonly<{ scanId: string }>) {
  const [link, setLink] = useState<CreatedShareLink | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoked, setRevoked] = useState(false);

  const create = useMutation({
    mutationFn: () =>
      apiRequest<CreatedShareLink>(`/scans/${scanId}/share-links`, {
        method: 'POST',
        body: { expiresInDays: 30 },
      }),
    onSuccess: (data) => {
      setLink(data);
      setRevoked(false);
      setCopied(false);
    },
  });
  const revoke = useMutation({
    mutationFn: () =>
      apiRequest<{ revoked: true }>(`/scans/${scanId}/share-links`, { method: 'DELETE' }),
    onSuccess: () => {
      setLink(null);
      setRevoked(true);
    },
  });

  const url = link && typeof window !== 'undefined' ? `${window.location.origin}${link.path}` : '';

  return (
    <div className="flex flex-col gap-2" data-testid="share-report-control">
      <Button
        size="sm"
        variant="secondary"
        disabled={create.isPending}
        onClick={() => create.mutate()}
      >
        {create.isPending ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        ) : (
          <Link2 className="h-4 w-4" aria-hidden="true" />
        )}
        <span>Share link (30 days)</span>
      </Button>
      {link && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-outline-subtle bg-surface p-3 text-caption">
          <label className="font-medium text-on-surface" htmlFor="share-link-url">
            Read-only link, expires {new Date(link.expiresAt).toLocaleDateString('en-GB')}
          </label>
          <div className="flex gap-2">
            <Input
              id="share-link-url"
              readOnly
              value={url}
              onFocus={(e) => e.currentTarget.select()}
              className="min-w-0 flex-1 rounded border border-outline bg-surface px-2 py-1.5 font-mono text-caption"
            />
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                void navigator.clipboard.writeText(url).then(() => setCopied(true));
              }}
            >
              {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </Button>
          </div>
          <button
            type="button"
            className="inline-flex items-center gap-1 self-start text-caption font-semibold text-error hover:underline"
            onClick={() => revoke.mutate()}
            disabled={revoke.isPending}
          >
            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
            Revoke all links for this report
          </button>
        </div>
      )}
      {revoked && (
        <p role="status" className="text-caption text-on-surface-subtle">
          All earlier share links for this report have been revoked.
        </p>
      )}
      {(create.isError || revoke.isError) && (
        <p role="alert" className="text-caption text-error">
          {(create.error ?? revoke.error) instanceof Error
            ? ((create.error ?? revoke.error) as Error).message
            : 'Something went wrong.'}
        </p>
      )}
    </div>
  );
}
