'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { fetchBranding, saveBranding } from '@/features/pro/api/pro.api';
import type { Branding } from '@/features/pro/api/pro.api';

const empty: Branding = {
  companyName: null,
  logoUrl: null,
  brandColor: null,
  reportFooter: null,
};

export function BrandingCard({
  workspaceId,
  canEdit,
}: Readonly<{ workspaceId: string; canEdit: boolean }>) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['workspace-branding', workspaceId],
    queryFn: () => fetchBranding(workspaceId),
  });
  const [form, setForm] = useState<Branding>(empty);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (query.data) setForm(query.data);
  }, [query.data]);

  const mutation = useMutation({
    mutationFn: () =>
      saveBranding(workspaceId, {
        companyName: form.companyName?.trim() || null,
        logoUrl: form.logoUrl?.trim() || null,
        brandColor: form.brandColor?.trim() || null,
        reportFooter: form.reportFooter?.trim() || null,
      }),
    onSuccess: async () => {
      setNotice('Branding saved.');
      await queryClient.invalidateQueries({
        queryKey: ['workspace-branding', workspaceId],
      });
    },
    onError: () => setNotice(null),
  });

  const set = (key: keyof Branding, value: string) =>
    setForm((f) => ({ ...f, [key]: value }));
  const input =
    'mt-1 w-full rounded-md border border-outline bg-surface px-3 py-2 text-[13px] disabled:opacity-60';

  return (
    <Card data-testid="branding-card">
      <h2 className="text-[16px] font-semibold text-on-surface">
        Report branding
      </h2>
      <p className="mt-1 text-[13px] text-on-surface-muted">
        Shown on public client report links for this workspace.
        {!canEdit && ' Only owners and admins can change this.'}
      </p>
      {query.isLoading && (
        <p className="mt-3 text-[13px] text-on-surface-muted">Loading…</p>
      )}
      <form
        className="mt-4 grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <label className="text-[13px] font-medium">
          Company name
          <input
            className={input}
            maxLength={80}
            disabled={!canEdit}
            value={form.companyName ?? ''}
            onChange={(e) => set('companyName', e.target.value)}
          />
        </label>
        <label className="text-[13px] font-medium">
          Brand colour
          <div className="mt-1 flex gap-2">
            <input
              type="color"
              aria-label="Pick brand colour"
              disabled={!canEdit}
              value={form.brandColor ?? '#2563EB'}
              onChange={(e) => set('brandColor', e.target.value)}
              className="h-9 w-12 rounded border border-outline"
            />
            <input
              className={input.replace('mt-1 ', '')}
              placeholder="#2563EB"
              maxLength={7}
              disabled={!canEdit}
              value={form.brandColor ?? ''}
              onChange={(e) => set('brandColor', e.target.value)}
            />
          </div>
        </label>
        <label className="text-[13px] font-medium sm:col-span-2">
          Logo URL (https only)
          <input
            className={input}
            maxLength={500}
            disabled={!canEdit}
            placeholder="https://example.com/logo.png"
            value={form.logoUrl ?? ''}
            onChange={(e) => set('logoUrl', e.target.value)}
          />
        </label>
        <label className="text-[13px] font-medium sm:col-span-2">
          Report footer
          <textarea
            className={input}
            rows={3}
            maxLength={500}
            disabled={!canEdit}
            value={form.reportFooter ?? ''}
            onChange={(e) => set('reportFooter', e.target.value)}
          />
        </label>
        {canEdit && (
          <div className="sm:col-span-2">
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? 'Saving…' : 'Save branding'}
            </Button>
            {notice && (
              <span role="status" className="ml-3 text-[13px] text-success">
                {notice}
              </span>
            )}
            {mutation.error && (
              <span role="alert" className="ml-3 text-[13px] text-error">
                {mutation.error instanceof Error
                  ? mutation.error.message
                  : 'Could not save branding.'}
              </span>
            )}
          </div>
        )}
      </form>
    </Card>
  );
}
