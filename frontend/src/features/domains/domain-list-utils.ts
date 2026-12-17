export type DomainSortKey = 'name' | 'score-desc' | 'score-asc' | 'scanned' | 'status';
export type GradeFilter = '' | 'A' | 'B' | 'C' | 'D' | 'F' | 'UNSCORED';
export type VerifiedFilter = '' | 'verified' | 'unverified';

export interface DomainFilters {
  q: string;
  sort: DomainSortKey;
  grade: GradeFilter;
  verified: VerifiedFilter;
}

export const DEFAULT_DOMAIN_FILTERS: DomainFilters = {
  q: '',
  sort: 'name',
  grade: '',
  verified: '',
};

export interface FilterableDomain {
  name: string;
  isVerified: boolean;
  currentScore: number | null;
  currentGrade: string | null;
  scoreTrend?: Array<{ score: number; scannedAt: string }>;
}

const SORT_KEYS: DomainSortKey[] = ['name', 'score-desc', 'score-asc', 'scanned', 'status'];
const GRADES: GradeFilter[] = ['A', 'B', 'C', 'D', 'F', 'UNSCORED'];

export function parseDomainFilters(
  get: (key: string) => string | null,
): DomainFilters {
  const sort = get('sort') as DomainSortKey | null;
  const grade = (get('grade') ?? '').toUpperCase() as GradeFilter;
  const verified = get('verified');
  return {
    q: (get('q') ?? '').slice(0, 100),
    sort: sort && SORT_KEYS.includes(sort) ? sort : 'name',
    grade: GRADES.includes(grade) ? grade : '',
    verified: verified === 'verified' || verified === 'unverified' ? verified : '',
  };
}

/** Only non-default values are serialised so URLs stay clean. */
export function serializeDomainFilters(filters: DomainFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set('q', filters.q.trim());
  if (filters.sort !== 'name') params.set('sort', filters.sort);
  if (filters.grade) params.set('grade', filters.grade);
  if (filters.verified) params.set('verified', filters.verified);
  return params;
}

export function hasActiveDomainFilters(filters: DomainFilters): boolean {
  return Boolean(filters.q.trim() || filters.grade || filters.verified);
}

export function lastScannedAt(domain: FilterableDomain): number {
  const last = domain.scoreTrend?.at(-1)?.scannedAt;
  const ts = last ? Date.parse(last) : NaN;
  return Number.isNaN(ts) ? 0 : ts;
}

export function filterAndSortDomains<T extends FilterableDomain>(
  domains: readonly T[],
  filters: DomainFilters,
): T[] {
  const q = filters.q.trim().toLowerCase();
  const filtered = domains.filter((d) => {
    if (q && !d.name.toLowerCase().includes(q)) return false;
    if (filters.verified === 'verified' && !d.isVerified) return false;
    if (filters.verified === 'unverified' && d.isVerified) return false;
    if (filters.grade === 'UNSCORED') {
      if (d.currentScore !== null) return false;
    } else if (filters.grade && (d.currentGrade ?? '').toUpperCase() !== filters.grade) {
      return false;
    }
    return true;
  });
  const byName = (a: T, b: T) => a.name.localeCompare(b.name);
  return filtered.sort((a, b) => {
    switch (filters.sort) {
      case 'score-desc':
      case 'score-asc': {
        // Unscored domains always sort last.
        if (a.currentScore === null && b.currentScore === null) return byName(a, b);
        if (a.currentScore === null) return 1;
        if (b.currentScore === null) return -1;
        const diff = a.currentScore - b.currentScore;
        return (filters.sort === 'score-asc' ? diff : -diff) || byName(a, b);
      }
      case 'scanned':
        return lastScannedAt(b) - lastScannedAt(a) || byName(a, b);
      case 'status':
        return Number(a.isVerified) - Number(b.isVerified) || byName(a, b);
      default:
        return byName(a, b);
    }
  });
}

/** Mean of current domain scores (scored domains only); null if none scored. */
export function averageDomainScore(
  domains: ReadonlyArray<{ currentScore: number | null }>,
): { average: number | null; scoredCount: number } {
  const scored = domains.filter((d) => typeof d.currentScore === 'number');
  if (scored.length === 0) return { average: null, scoredCount: 0 };
  const sum = scored.reduce((t, d) => t + (d.currentScore ?? 0), 0);
  return { average: Math.round(sum / scored.length), scoredCount: scored.length };
}

export interface UrgentFindingSummary {
  id: string;
  title: string;
  severity: string | null;
}

export interface UrgentFixRow {
  domainId: string;
  domainName: string;
  title: string;
  severity: string | null;
  domainUrgentCount: number;
}

/** Top urgent findings across domains, critical first, then by domain urgency. */
export function collectUrgentFixes(
  domains: ReadonlyArray<{
    id: string;
    name: string;
    urgentFixes?: number;
    urgentFindings?: UrgentFindingSummary[];
  }>,
  max = 6,
): UrgentFixRow[] {
  const rank = (s: string | null) => (s === 'CRITICAL' ? 0 : s === 'HIGH' ? 1 : 2);
  const rows: UrgentFixRow[] = [];
  for (const d of domains) {
    for (const f of d.urgentFindings ?? []) {
      rows.push({
        domainId: d.id,
        domainName: d.name,
        title: f.title,
        severity: f.severity,
        domainUrgentCount: d.urgentFixes ?? 0,
      });
    }
  }
  rows.sort(
    (a, b) =>
      rank(a.severity) - rank(b.severity) ||
      b.domainUrgentCount - a.domainUrgentCount ||
      a.domainName.localeCompare(b.domainName),
  );
  return rows.slice(0, max);
}

/** Aggregate trend: per-position mean across domains that have trend data. */
export function aggregateTrend(
  domains: ReadonlyArray<{ scoreTrend?: Array<{ score: number }> }>,
): number[] {
  const series = domains
    .map((d) => (d.scoreTrend ?? []).map((p) => p.score))
    .filter((s) => s.length > 0);
  if (series.length === 0) return [];
  const len = Math.max(...series.map((s) => s.length));
  const out: number[] = [];
  for (let i = 0; i < len; i += 1) {
    // Align right so the latest points of every domain line up.
    const vals = series
      .map((s) => s[s.length - len + i])
      .filter((v): v is number => typeof v === 'number');
    if (vals.length > 0) {
      out.push(Math.round(vals.reduce((t, v) => t + v, 0) / vals.length));
    }
  }
  return out;
}

/**
 * Multi-scan aggregate trend: averages only domains with at least two scans so
 * newly added single-scan domains do not create artificial drops.
 */
export function aggregateMultiScanTrend(
  domains: ReadonlyArray<{ scoreTrend?: Array<{ score: number }> }>,
): number[] {
  const multiScanDomains = domains.filter((d) => (d.scoreTrend?.length ?? 0) >= 2);
  return aggregateTrend(multiScanDomains);
}
