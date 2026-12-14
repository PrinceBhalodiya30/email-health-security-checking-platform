'use client';

import { Bookmark, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { hasActiveDomainFilters, type DomainFilters } from './domain-list-utils';
import {
  deleteView,
  filtersOfView,
  loadSavedViews,
  MAX_VIEW_NAME,
  saveView,
  type SavedDomainView,
} from './saved-views';
import { Input } from '@/components/ui/field';

const REASON_TEXT = {
  'empty-name': 'Enter a name for this view.',
  'no-filters': 'Set a search, sort, grade or verification filter first.',
  limit: 'You can keep up to 10 saved views. Delete one first.',
  storage: 'Could not save: this browser is blocking local storage.',
} as const;

export function SavedViewsBar({
  userId,
  filters,
  onApply,
}: Readonly<{ userId: string; filters: DomainFilters; onApply: (next: DomainFilters) => void }>) {
  const [views, setViews] = useState<SavedDomainView[]>([]);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => setViews(loadSavedViews(userId)), [userId]);

  const submit = () => {
    const result = saveView(userId, name, filters, views);
    if (result.ok) {
      setViews(result.views);
      setName('');
      setSaving(false);
      setMessage(null);
    } else {
      setMessage(REASON_TEXT[result.reason]);
    }
  };

  if (views.length === 0 && !saving && !hasActiveDomainFilters(filters)) return null;

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="saved-views">
      <span className="flex items-center gap-1 text-caption font-semibold text-on-surface-subtle">
        <Bookmark className="h-3.5 w-3.5" aria-hidden="true" /> Saved views
      </span>
      {views.map((view) => (
        <span key={view.id} className="inline-flex items-center rounded-full border border-outline-subtle">
          <button
            type="button"
            onClick={() => onApply(filtersOfView(view))}
            className="cursor-pointer rounded-l-full px-3 py-1 text-caption font-medium text-on-surface hover:bg-surface-subtle"
          >
            {view.name}
          </button>
          <button
            type="button"
            aria-label={`Delete saved view ${view.name}`}
            onClick={() => setViews(deleteView(userId, view.id, views))}
            className="cursor-pointer rounded-r-full px-1.5 py-1 text-on-surface-muted hover:text-error"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </span>
      ))}
      {saving ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Input
            autoFocus
            aria-label="Saved view name"
            value={name}
            maxLength={MAX_VIEW_NAME}
            onChange={(e) => setName(e.target.value)}
            className="w-auto h-8 rounded-lg border border-outline bg-surface px-2 text-caption text-on-surface"
          />
          <Button size="sm" type="submit">Save</Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => { setSaving(false); setMessage(null); }}>
            Cancel
          </Button>
        </form>
      ) : (
        hasActiveDomainFilters(filters) && (
          <Button size="sm" variant="secondary" onClick={() => setSaving(true)}>
            Save current filters
          </Button>
        )
      )}
      {message && <span role="alert" className="text-caption text-error">{message}</span>}
    </div>
  );
}
