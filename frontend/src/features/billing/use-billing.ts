"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  cancelProtect,
  cancelProtectNow,
  confirmProtectCheckout,
  createPortalSession,
  fetchInvoices,
  fetchPayments,
  reactivateProtect,
  changeProtectedQuantity,
  fetchBillingSummary,
  fetchEntitlements,
  fetchSelectedDomains,
  startProtectCheckout,
} from "./api/billing.api";

export const entitlementsKey = (workspaceId: string) =>
  ["billing", workspaceId, "entitlements"] as const;
export const summaryKey = (workspaceId: string) =>
  ["billing", workspaceId, "summary"] as const;

/** Server-derived entitlements; the UI never decides activity itself. */
export function useEntitlements(
  workspaceId: string | null | undefined,
  options: { pollMs?: number | false } = {},
) {
  return useQuery({
    queryKey: entitlementsKey(workspaceId ?? ""),
    queryFn: () => fetchEntitlements(workspaceId as string),
    enabled: Boolean(workspaceId),
    refetchInterval: options.pollMs ?? false,
  });
}

/** OWNER/ADMIN only; the backend returns 403 for anyone else. */
export function useBillingSummary(
  workspaceId: string | null | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: summaryKey(workspaceId ?? ""),
    queryFn: () => fetchBillingSummary(workspaceId as string),
    enabled: Boolean(workspaceId) && enabled,
    retry: false,
  });
}

function useBillingInvalidation(workspaceId: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["billing", workspaceId] });
}

export function useChangeQuantity(workspaceId: string) {
  const invalidate = useBillingInvalidation(workspaceId);
  return useMutation({
    mutationFn: (quantity: number) =>
      changeProtectedQuantity(workspaceId, quantity),
    onSettled: invalidate,
  });
}

export function useCancelProtect(workspaceId: string) {
  const invalidate = useBillingInvalidation(workspaceId);
  return useMutation({
    mutationFn: () => cancelProtect(workspaceId),
    onSettled: invalidate,
  });
}

/** Confirms a Protect checkout on return from Stripe, then refreshes everything that depends on it. */
export function useConfirmProtectCheckout(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) =>
      confirmProtectCheckout(workspaceId, sessionId),
    onSuccess: (entitlements) => {
      qc.setQueryData(entitlementsKey(workspaceId), entitlements);
      // ["billing", ws] covers entitlements, summary and selected-domains.
      for (const key of [
        ["billing", workspaceId],
        ["monitoring"],
        ["protection-monitoring"],
        ["protected-domains-list"],
      ])
        void qc.invalidateQueries({ queryKey: key });
    },
  });
}

export function useStartCheckout(workspaceId: string) {
  return useMutation({
    mutationFn: (input: { quantity: number; domainIds?: string[] }) =>
      startProtectCheckout(workspaceId, input.quantity, input.domainIds),
  });
}

/** Server-remembered pre-payment domain choice. Only asked for once Protect is confirmed. */
export function useSelectedDomains(
  workspaceId: string | null | undefined,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ["billing", workspaceId ?? "", "selected-domains"],
    queryFn: () => fetchSelectedDomains(workspaceId as string),
    enabled: Boolean(workspaceId) && enabled,
    retry: false,
    staleTime: 30_000,
  });
}

export function useReactivateProtect(workspaceId: string) {
  const invalidate = useBillingInvalidation(workspaceId);
  return useMutation({
    mutationFn: () => reactivateProtect(workspaceId),
    onSettled: invalidate,
  });
}

export function useCancelProtectNow(workspaceId: string) {
  const invalidate = useBillingInvalidation(workspaceId);
  return useMutation({
    mutationFn: () => cancelProtectNow(workspaceId),
    onSettled: invalidate,
  });
}

export function usePortalSession(workspaceId: string) {
  return useMutation({ mutationFn: () => createPortalSession(workspaceId) });
}

export function usePayments(
  workspaceId: string | null | undefined,
  cursor?: string,
  enabled = true,
) {
  return useQuery({
    queryKey: ["billing", workspaceId ?? "", "payments", cursor ?? ""],
    queryFn: () => fetchPayments(workspaceId as string, cursor),
    enabled: Boolean(workspaceId) && enabled,
    retry: false,
  });
}

export function useInvoices(
  workspaceId: string | null | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: ["billing", workspaceId ?? "", "invoices"],
    queryFn: () => fetchInvoices(workspaceId as string),
    enabled: Boolean(workspaceId) && enabled,
    retry: false,
  });
}
