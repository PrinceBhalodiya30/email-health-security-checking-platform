'use client';

import { ClearFiltersButton } from '@/components/ui/clear-filters-button';
import {
  DEFAULT_DOMAIN_FILTERS,
  hasActiveDomainFilters,
  type DomainFilters,
  type DomainSortKey,
  type GradeFilter,
  type VerifiedFilter,
} from './domain-list-utils';
import { Input, Select } from '@/components/ui/field';

const FIELD =
  'h-10 w-full rounded-lg border border-outline bg-surface px-3 text-body-sm text-on-surface focus:border-primary focus:outline-none';
const LABEL = 'mb-1 block text-caption font-semibold text-on-surface-subtle';

export function DomainFilterBar({
  idPrefix,
  filters,
  onChange,
  resultCount,
  totalCount,
}: Readonly<{
  idPrefix: string;
  filters: DomainFilters;
  onChange: (next: DomainFilters) => void;
  resultCount: number;
  totalCount: number;
}>) {
  const active = hasActiveDomainFilters(filters);
  return (
    <form
      role="search"
      aria-label="Filter domains"
      onSubmit={(e) => e.preventDefault()}
      className="space-y-2"
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5 lg:items-end">
        <div className="lg:col-span-2">
          <label htmlFor={`${idPrefix}-search`} className={LABEL}>
            Search domains
          </label>
          <Input
            id={`${idPrefix}-search`}
            type="search"
            value={filters.q}
            maxLength={100}
            onChange={(e) => onChange({ ...filters, q: e.target.value })}
            placeholder="e.g. mystore.com"
            className={FIELD}
          />
        </div>
        <div>
          <label htmlFor={`${idPrefix}-sort`} className={LABEL}>
            Sort by
          </label>
          <Select
            id={`${idPrefix}-sort`}
            value={filters.sort}
            onChange={(e) =>
              onChange({ ...filters, sort: e.target.value as DomainSortKey })
            }
            className={FIELD}
          >
            <option value="name">Name (A-Z)</option>
            <option value="score-desc">Score (high to low)</option>
            <option value="score-asc">Score (low to high)</option>
            <option value="scanned">Last scanned</option>
            <option value="status">Status (unverified first)</option>
          </Select>
        </div>
        <div>
          <label htmlFor={`${idPrefix}-grade`} className={LABEL}>
            Grade
          </label>
          <Select
            id={`${idPrefix}-grade`}
            value={filters.grade}
            onChange={(e) =>
              onChange({ ...filters, grade: e.target.value as GradeFilter })
            }
            className={FIELD}
          >
            <option value="">All grades</option>
            {['A', 'B', 'C', 'D', 'F'].map((g) => (
              <option key={g} value={g}>
                Grade {g}
              </option>
            ))}
            <option value="UNSCORED">Not scored yet</option>
          </Select>
        </div>
        <div>
          <label htmlFor={`${idPrefix}-verified`} className={LABEL}>
            Verification
          </label>
          <Select
            id={`${idPrefix}-verified`}
            value={filters.verified}
            onChange={(e) =>
              onChange({ ...filters, verified: e.target.value as VerifiedFilter })
            }
            className={FIELD}
          >
            <option value="">All domains</option>
            <option value="verified">Verified (monitoring available)</option>
            <option value="unverified">Not verified</option>
          </Select>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <p role="status" aria-live="polite" className="text-caption text-on-surface-muted">
          Showing {resultCount} of {totalCount} domain{totalCount === 1 ? '' : 's'}
        </p>
        {active && (
          <ClearFiltersButton
            onClick={() => onChange({ ...DEFAULT_DOMAIN_FILTERS, sort: filters.sort })}
          />
        )}
      </div>
    </form>
  );
}
