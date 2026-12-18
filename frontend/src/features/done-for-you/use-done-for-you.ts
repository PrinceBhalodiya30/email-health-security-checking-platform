"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  approveAgreedFixes,
  cancelOrder,
  confirmOrderCheckout,
  createOrder,
  fetchOrder,
  fetchOrders,
  resumeOrderCheckout,
  updateJobDetails,
  type CreateOrderInput,
  type OrderDetail,
} from "./api/done-for-you.api";

const key = (workspaceId: string) => ["done-for-you", workspaceId] as const;

export function useOrders(
  workspaceId: string | null | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: [...key(workspaceId ?? ""), "orders"],
    queryFn: () => fetchOrders(workspaceId as string),
    enabled: Boolean(workspaceId) && enabled,
    retry: false,
  });
}

/** Polls while a payment is being confirmed or the order is moving, then stops. */
export function shouldPollOrder(
  order: OrderDetail | undefined,
  waitingForPayment: boolean,
): boolean {
  if (!order) return false;
  if (order.status === "PENDING_PAYMENT") return waitingForPayment;
  return order.status === "PAID" || order.status === "IN_PROGRESS";
}

export function useOrder(
  workspaceId: string | null | undefined,
  orderId: string,
  options: { waitingForPayment?: boolean } = {},
) {
  return useQuery({
    queryKey: [...key(workspaceId ?? ""), "order", orderId],
    queryFn: () => fetchOrder(workspaceId as string, orderId),
    enabled: Boolean(workspaceId),
    retry: false,
    refetchInterval: (q) =>
      shouldPollOrder(q.state.data, options.waitingForPayment === true)
        ? 3000
        : false,
  });
}

function useInvalidate(workspaceId: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: key(workspaceId) });
}

export function useCreateOrder(workspaceId: string) {
  return useMutation({
    mutationFn: (input: CreateOrderInput) => createOrder(workspaceId, input),
  });
}

export function useResumeCheckout(workspaceId: string) {
  return useMutation({
    mutationFn: (orderId: string) => resumeOrderCheckout(workspaceId, orderId),
  });
}

export function useConfirmOrderCheckout(workspaceId: string, orderId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) =>
      confirmOrderCheckout(workspaceId, orderId, sessionId),
    onSuccess: (order) => {
      qc.setQueryData([...key(workspaceId), "order", orderId], order);
      void qc.invalidateQueries({ queryKey: key(workspaceId) });
      void qc.invalidateQueries({ queryKey: ["billing", workspaceId] });
    },
  });
}

export function useCancelOrder(workspaceId: string) {
  const invalidate = useInvalidate(workspaceId);
  return useMutation({
    mutationFn: (orderId: string) => cancelOrder(workspaceId, orderId),
    onSettled: invalidate,
  });
}

export function useUpdateJobDetails(workspaceId: string, orderId: string) {
  const invalidate = useInvalidate(workspaceId);
  return useMutation({
    mutationFn: (body: { dnsHost?: string; customerNotes?: string }) =>
      updateJobDetails(workspaceId, orderId, body),
    onSettled: invalidate,
  });
}

export function useApproveAgreedFixes(workspaceId: string, orderId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => approveAgreedFixes(workspaceId, orderId),
    onSuccess: (order) => {
      qc.setQueryData([...key(workspaceId), "order", orderId], order);
      void qc.invalidateQueries({ queryKey: key(workspaceId) });
    },
  });
}
