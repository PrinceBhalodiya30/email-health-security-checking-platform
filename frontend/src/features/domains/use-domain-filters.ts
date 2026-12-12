'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useMemo } from 'react';
import {
  parseDomainFilters,
  serializeDomainFilters,
  type DomainFilters,
} from './domain-list-utils';

/** Domain list filters kept in the URL query string (shareable, back-button safe). */
export function useDomainFilters(): [DomainFilters, (next: DomainFilters) => void] {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const raw = searchParams.toString();
  const filters = useMemo(
    () => parseDomainFilters((key) => new URLSearchParams(raw).get(key)),
    [raw],
  );
  const setFilters = useCallback(
    (next: DomainFilters) => {
      const qs = serializeDomainFilters(next).toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [router, pathname],
  );
  return [filters, setFilters];
}
