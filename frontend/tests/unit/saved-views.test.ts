import { DEFAULT_DOMAIN_FILTERS } from '@/features/domains/domain-list-utils';
import { deleteView, filtersOfView, loadSavedViews, MAX_SAVED_VIEWS, saveView } from '@/features/domains/saved-views';

const failing = { ...DEFAULT_DOMAIN_FILTERS, grade: 'F' as const, sort: 'score-asc' as const };

describe('saved domain views', () => {
  beforeEach(() => window.localStorage.clear());

  it('saves, reloads and re-applies filters per user', () => {
    const res = saveView('u1', ' Failing ', failing, []);
    expect(res.ok).toBe(true);
    const views = loadSavedViews('u1');
    expect(views).toHaveLength(1);
    expect(views[0].name).toBe('Failing');
    expect(filtersOfView(views[0])).toEqual(failing);
    expect(loadSavedViews('u2')).toEqual([]);
  });

  it('refuses empty names and a view with no active filters', () => {
    expect(saveView('u1', '  ', failing, [])).toEqual({ ok: false, reason: 'empty-name' });
    expect(saveView('u1', 'x', DEFAULT_DOMAIN_FILTERS, [])).toEqual({ ok: false, reason: 'no-filters' });
  });

  it('replaces a view with the same name instead of duplicating', () => {
    const first = saveView('u1', 'Mine', failing, []);
    if (!first.ok) throw new Error('save failed');
    const second = saveView('u1', 'mine', { ...failing, grade: 'D' }, first.views);
    if (!second.ok) throw new Error('save failed');
    expect(second.views).toHaveLength(1);
    expect(filtersOfView(second.views[0]).grade).toBe('D');
  });

  it('enforces the limit and supports delete', () => {
    let views = [] as ReturnType<typeof loadSavedViews>;
    for (let i = 0; i < MAX_SAVED_VIEWS; i += 1) {
      const r = saveView('u1', `v${i}`, failing, views);
      if (!r.ok) throw new Error('save failed');
      views = r.views;
    }
    expect(saveView('u1', 'extra', failing, views)).toEqual({ ok: false, reason: 'limit' });
    expect(deleteView('u1', views[0].id, views)).toHaveLength(MAX_SAVED_VIEWS - 1);
  });

  it('ignores corrupt stored data', () => {
    window.localStorage.setItem('sendora:domain-views:u1', '{not json');
    expect(loadSavedViews('u1')).toEqual([]);
    window.localStorage.setItem('sendora:domain-views:u1', JSON.stringify([{ id: 1 }, { id: 'a', name: 'n', query: 'q=x' }]));
    expect(loadSavedViews('u1')).toHaveLength(1);
  });
});
