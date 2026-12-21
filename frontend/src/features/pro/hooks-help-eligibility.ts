import { useQuery } from '@tanstack/react-query';
import { fetchHelpEligibility } from '@/features/pro/api/pro.api';

/**
 * Staff-assisted DNS help is a Done for You benefit. The server is the authority
 * (it re-checks on request); this only decides which control to show.
 * `eligible` is true while loading or on a lookup error, so a paying customer is
 * never shown a sales prompt by mistake; the request itself would still be refused.
 */
export function useHelpEligibility(domainId: string | undefined, enabled = true) {
  const q = useQuery({
    queryKey: ['help-eligibility', domainId],
    queryFn: () => fetchHelpEligibility(domainId as string),
    enabled: enabled && Boolean(domainId),
  });
  return {
    loading: q.isLoading,
    eligible: q.data ? q.data.eligible : true,
  };
}
