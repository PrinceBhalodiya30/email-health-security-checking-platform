import {
  aggregateTrend,
  averageDomainScore,
  collectUrgentFixes,
  filterAndSortDomains,
  parseDomainFilters,
  serializeDomainFilters,
  DEFAULT_DOMAIN_FILTERS,
} from '@/features/domains/domain-list-utils';
import {
  formatBadgeCount,
  isScanActive,
  newAlertsMessage,
  scansListRefetchInterval,
  verificationRefetchInterval,
} from '@/features/live/polling';

const d = (name: string, score: number | null, grade: string | null, verified = true, last?: string) => ({
  id: name,
  name,
  isVerified: verified,
  currentScore: score,
  currentGrade: grade,
  scoreTrend: last ? [{ score: score ?? 0, scannedAt: last }] : [],
});

describe('polling helpers', () => {
  it('polls scans only while queued/running', () => {
    expect(scansListRefetchInterval([{ status: 'COMPLETED' }])).toBe(false);
    expect(scansListRefetchInterval([{ status: 'COMPLETED' }, { status: 'RUNNING' }])).toBeGreaterThan(0);
    expect(scansListRefetchInterval(undefined)).toBe(false);
    expect(isScanActive('queued')).toBe(true);
  });
  it('polls verification only after challenge until terminal state', () => {
    expect(verificationRefetchInterval(false, 'PENDING')).toBe(false);
    expect(verificationRefetchInterval(true, 'PENDING')).toBeGreaterThan(0);
    for (const s of ['VERIFIED', 'EXPIRED', 'FAILED']) {
      expect(verificationRefetchInterval(true, s)).toBe(false);
    }
  });
  it('caps badge at 99+ and hides zero', () => {
    expect(formatBadgeCount(0)).toBeNull();
    expect(formatBadgeCount(7)).toBe('7');
    expect(formatBadgeCount(100)).toBe('99+');
    expect(newAlertsMessage(1)).toBe('1 new alert');
    expect(newAlertsMessage(3)).toBe('3 new alerts');
    expect(newAlertsMessage(0)).toBe('');
  });
});

describe('domain list utils', () => {
  const list = [
    d('b.com', 60, 'D', false, '2026-01-02T00:00:00Z'),
    d('a.com', 90, 'A', true, '2026-01-03T00:00:00Z'),
    d('c.com', null, null, true),
  ];
  it('filters by search, grade, verification', () => {
    expect(filterAndSortDomains(list, { ...DEFAULT_DOMAIN_FILTERS, q: 'B.CO' }).map((x) => x.name)).toEqual(['b.com']);
    expect(filterAndSortDomains(list, { ...DEFAULT_DOMAIN_FILTERS, grade: 'UNSCORED' }).map((x) => x.name)).toEqual(['c.com']);
    expect(filterAndSortDomains(list, { ...DEFAULT_DOMAIN_FILTERS, verified: 'unverified' }).map((x) => x.name)).toEqual(['b.com']);
    expect(filterAndSortDomains(list, { ...DEFAULT_DOMAIN_FILTERS, q: 'zzz' })).toEqual([]);
  });
  it('sorts with unscored last and by last scanned', () => {
    expect(filterAndSortDomains(list, { ...DEFAULT_DOMAIN_FILTERS, sort: 'score-desc' }).map((x) => x.name)).toEqual(['a.com', 'b.com', 'c.com']);
    expect(filterAndSortDomains(list, { ...DEFAULT_DOMAIN_FILTERS, sort: 'score-asc' }).map((x) => x.name)).toEqual(['b.com', 'a.com', 'c.com']);
    expect(filterAndSortDomains(list, { ...DEFAULT_DOMAIN_FILTERS, sort: 'scanned' }).map((x) => x.name)).toEqual(['a.com', 'b.com', 'c.com']);
    expect(filterAndSortDomains(list, { ...DEFAULT_DOMAIN_FILTERS, sort: 'status' })[0].name).toBe('b.com');
  });
  it('round-trips URL params and rejects junk', () => {
    const f = { q: 'shop', sort: 'score-asc' as const, grade: 'B' as const, verified: 'verified' as const };
    const qs = serializeDomainFilters(f);
    expect(parseDomainFilters((k) => qs.get(k))).toEqual(f);
    expect(parseDomainFilters((k) => (k === 'sort' ? 'evil' : k === 'grade' ? 'Z' : null))).toEqual(DEFAULT_DOMAIN_FILTERS);
    expect(serializeDomainFilters(DEFAULT_DOMAIN_FILTERS).toString()).toBe('');
  });
  it('averages current domain scores, ignoring unscored', () => {
    expect(averageDomainScore(list)).toEqual({ average: 75, scoredCount: 2 });
    expect(averageDomainScore([d('x', null, null)])).toEqual({ average: null, scoredCount: 0 });
  });
  it('collects urgent fixes critical-first and aggregates trends', () => {
    const rows = collectUrgentFixes([
      { id: '1', name: 'a.com', urgentFixes: 1, urgentFindings: [{ id: 'f1', title: 'High one', severity: 'HIGH' }] },
      { id: '2', name: 'b.com', urgentFixes: 1, urgentFindings: [{ id: 'f2', title: 'Crit', severity: 'CRITICAL' }] },
    ]);
    expect(rows.map((r) => r.title)).toEqual(['Crit', 'High one']);
    expect(aggregateTrend([{ scoreTrend: [{ score: 50 }, { score: 70 }] }, { scoreTrend: [{ score: 90 }] }])).toEqual([50, 80]);
    expect(aggregateTrend([])).toEqual([]);
  });
});
