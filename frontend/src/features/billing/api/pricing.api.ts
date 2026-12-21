import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/api/client";

export interface PricingInfo {
  currency: string;
  free: { maxSavedDomains: number };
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
 * Placeholder used until the live price list loads (or if the API is unreachable). It deliberately
 * carries no amounts: every figure is NaN, which `formatMoney` renders as a placeholder and
 * components check with `Number.isFinite`, so a price or limit is never invented client-side. The API is authoritative.
 */
export const UNLOADED_PRICING: PricingInfo = {
  currency: "GBP",
  free: { maxSavedDomains: Number.NaN },
  protect: {
    unitAmountMinor: Number.NaN,
    interval: "month",
    maxDomains: Number.NaN,
    available: false,
  },
  doneForYou: { amountMinor: Number.NaN, available: false },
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
    pricing: q.data ?? UNLOADED_PRICING,
    loaded: Boolean(q.data),
    isError: q.isError,
    refetch: () => void q.refetch(),
  };
}
