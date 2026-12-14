import {
  hasActiveDomainFilters,
  parseDomainFilters,
  serializeDomainFilters,
  type DomainFilters,
} from './domain-list-utils';

export interface SavedDomainView {
  id: string;
  name: string;
  /** Filters serialised as a query string (same format as the page URL). */
  query: string;
}

export const MAX_SAVED_VIEWS = 10;
export const MAX_VIEW_NAME = 40;

const storageKey = (userId: string) => `sendora:domain-views:${userId}`;

function isView(value: unknown): value is SavedDomainView {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === 'string' && typeof v.name === 'string' && typeof v.query === 'string';
}

/** Saved views live in this browser only (no server state), keyed by user. */
export function loadSavedViews(userId: string): SavedDomainView[] {
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isView).slice(0, MAX_SAVED_VIEWS) : [];
  } catch {
    return [];
  }
}

function persist(userId: string, views: SavedDomainView[]): boolean {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(views));
    return true;
  } catch {
    return false;
  }
}

export type SaveViewResult =
  | { ok: true; views: SavedDomainView[] }
  | { ok: false; reason: 'empty-name' | 'no-filters' | 'limit' | 'storage' };

/** Saving with an existing name (case-insensitive) replaces that view. */
export function saveView(
  userId: string,
  rawName: string,
  filters: DomainFilters,
  existing: SavedDomainView[],
): SaveViewResult {
  const name = rawName.trim().slice(0, MAX_VIEW_NAME);
  if (!name) return { ok: false, reason: 'empty-name' };
  if (!hasActiveDomainFilters(filters)) return { ok: false, reason: 'no-filters' };
  const query = serializeDomainFilters(filters).toString();
  const sameName = existing.find((v) => v.name.toLowerCase() === name.toLowerCase());
  let next: SavedDomainView[];
  if (sameName) {
    next = existing.map((v) => (v.id === sameName.id ? { ...v, name, query } : v));
  } else {
    if (existing.length >= MAX_SAVED_VIEWS) return { ok: false, reason: 'limit' };
    next = [...existing, { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, query }];
  }
  return persist(userId, next) ? { ok: true, views: next } : { ok: false, reason: 'storage' };
}

export function deleteView(userId: string, id: string, existing: SavedDomainView[]): SavedDomainView[] {
  const next = existing.filter((v) => v.id !== id);
  persist(userId, next);
  return next;
}

export function filtersOfView(view: SavedDomainView): DomainFilters {
  const params = new URLSearchParams(view.query);
  return parseDomainFilters((key) => params.get(key));
}
