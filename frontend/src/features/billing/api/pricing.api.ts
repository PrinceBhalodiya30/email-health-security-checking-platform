import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/api/client";

export interface PricingInfo {
  currency: string;
  protect: {
    unitAmountMinor: number;
    interval: "month";
    maxDomains: number;
    available: boolean;
  };
  doneForYou: { amountMinor: number; available: boolean };
  mode: "test" | "live" | null;
}

/**
 * Approved launch prices, used only until the live price list loads (and if the API is
 * unreachable) so public pages never render blank. The API is authoritative.
 */
export const DEFAULT_PRICING: PricingInfo = {
  currency: "GBP",
  protect: {
    unitAmountMinor: 900,
    interval: "month",
    maxDomains: 25,
    available: false,
  },
  doneForYou: { amountMinor: 14900, available: false },
  mode: null,
};

export const fetchPricing = () => apiRequest<PricingInfo>("/billing/pricing");

export function usePricing() {
  const q = useQuery({
    queryKey: ["billing", "pricing"],
    queryFn: fetchPricing,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  return {
    pricing: q.data ?? DEFAULT_PRICING,
    loaded: Boolean(q.data),
    isError: q.isError,
  };
}
