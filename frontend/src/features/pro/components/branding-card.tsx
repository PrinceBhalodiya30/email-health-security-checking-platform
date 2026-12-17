'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';
import { Field, Input, Textarea } from '@/components/ui/field';
import { SkeletonRows } from '@/components/ui/skeleton';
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

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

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

  const set = (key: keyof Branding, value: string) => {
    setNotice(null);
    setForm((f) => ({ ...f, [key]: value }));
  };

  return (
    <Card data-testid="branding-card">
      <h2 className="text-h3 font-semibold text-on-surface">
        Report branding
      </h2>
      <p className="mt-1 text-body-sm text-on-surface-muted">
        Shown on public client report links for this workspace.
        {!canEdit && ' Only owners and admins can change this.'}
      </p>
      {query.isLoading && (
        <div className="mt-3">
          <SkeletonRows rows={2} label="Loading branding" />
        </div>
      )}
      <form
        className="mt-4 grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <Field label="Company name">
          <Input
            maxLength={80}
            disabled={!canEdit}
            value={form.companyName ?? ''}
            onChange={(e) => set('companyName', e.target.value)}
          />
        </Field>
        <div className="space-y-1.5">
          <label htmlFor="branding-colour-hex" className="block text-body-sm font-semibold text-on-surface">
            Brand colour
          </label>
          <div className="flex gap-2">
            <input
              type="color"
              aria-label="Pick brand colour"
              disabled={!canEdit}
              value={form.brandColor ?? '#2563EB'}
              onChange={(e) => set('brandColor', e.target.value)}
              className="h-11 w-12 rounded border border-outline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            />
            <Input
              id="branding-colour-hex"
              placeholder="#2563EB"
              maxLength={7}
              disabled={!canEdit}
              value={form.brandColor ?? ''}
              onChange={(e) => set('brandColor', e.target.value)}
            />
          </div>
        </div>
        <Field label="Logo URL (https only)" className="sm:col-span-2">
          <Input
            maxLength={500}
            disabled={!canEdit}
            placeholder="https://example.com/logo.png"
            value={form.logoUrl ?? ''}
            onChange={(e) => set('logoUrl', e.target.value)}
          />
        </Field>
        <Field label="Report footer" className="sm:col-span-2">
          <Textarea
            rows={3}
            maxLength={500}
            disabled={!canEdit}
            value={form.reportFooter ?? ''}
            onChange={(e) => set('reportFooter', e.target.value)}
          />
        </Field>
        {canEdit && (
          <div className="sm:col-span-2">
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? 'Saving…' : 'Save branding'}
            </Button>
            {notice && (
              <span role="status" className="ml-3 text-body-sm text-pass">
                {notice}
              </span>
            )}
            {mutation.error && (
              <Alert variant="error" className="mt-3">
                {mutation.error instanceof Error
                  ? mutation.error.message
                  : 'Could not save branding.'}
              </Alert>
            )}
          </div>
        )}
      </form>
    </Card>
  );
}
