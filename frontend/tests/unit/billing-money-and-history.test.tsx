import { fireEvent, render, screen } from "@testing-library/react";
import { paymentStatusLabel } from "@/features/billing/billing-state";
import {
  describePayment,
  PaymentHistory,
  paymentStatus,
} from "@/features/billing/components/payment-history";
import { formatMoney, monthlyEstimateMinor } from "@/features/billing/money";
import { isSafeCheckoutUrl } from "@/features/billing/safe-url";
import { describeProtectionChange } from "@/features/billing/components/workspace-protection-panel";
import {
  CheckoutReturnNotice,
  OrderDetailView,
} from "@/features/done-for-you/components/order-detail";
import { ORDER_STATUS_LABEL } from "@/features/done-for-you/order-labels";
import {
  shouldPollOrder,
  useOrder,
} from "@/features/done-for-you/use-done-for-you";
import type { OrderDetail } from "@/features/done-for-you/api/done-for-you.api";
import { useActiveWorkspace } from "@/features/workspaces/use-active-workspace";
import { useInvoices, usePayments } from "@/features/billing/use-billing";

jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useActiveWorkspace: jest.fn(),
}));
jest.mock("@/features/billing/use-billing", () => ({
  usePayments: jest.fn(),
  useInvoices: jest.fn(),
}));
jest.mock("@/features/done-for-you/use-done-for-you", () => {
  const actual = jest.requireActual("@/features/done-for-you/use-done-for-you");
  return {
    ...actual,
    useOrder: jest.fn(),
    useCancelOrder: jest.fn(() => ({ isPending: false, mutate: jest.fn() })),
    useResumeCheckout: jest.fn(() => ({ isPending: false, mutate: jest.fn() })),
    useConfirmOrderCheckout: jest.fn(() => ({
      isPending: false,
      mutate: jest.fn(),
    })),
    useUpdateJobDetails: jest.fn(() => ({
      isPending: false,
      mutate: jest.fn(),
    })),
  };
});

describe("money", () => {
  it("formats GBP pence", () => {
    expect(formatMoney(900)).toBe("£9");
    expect(formatMoney(14900)).toBe("£149");
    expect(formatMoney(1250)).toBe("£12.50");
    expect(formatMoney(0)).toBe("£0");
  });
  it("estimates the monthly amount from quantity", () => {
    expect(monthlyEstimateMinor(900, 3)).toBe(2700);
    expect(monthlyEstimateMinor(900, -1)).toBe(0);
  });
});

describe("paymentStatusLabel", () => {
  it("reflects backend-confirmed state only", () => {
    expect(paymentStatusLabel(null)).toBe("No payment due");
    expect(paymentStatusLabel({ status: "ACTIVE", inGracePeriod: false })).toBe(
      "Paid and up to date",
    );
    expect(
      paymentStatusLabel({ status: "PAST_DUE", inGracePeriod: true }),
    ).toMatch(/grace/);
    expect(
      paymentStatusLabel({ status: "PAST_DUE", inGracePeriod: false }),
    ).toBe("Payment past due");
    expect(
      paymentStatusLabel({ status: "INCOMPLETE", inGracePeriod: false }),
    ).toBe("Awaiting payment confirmation");
    expect(
      paymentStatusLabel({ status: "CANCELED", inGracePeriod: false }),
    ).toBe("Subscription ended");
  });
});

describe("payment history labels", () => {
  it("describes Protect, Done for You and refunds", () => {
    expect(
      describePayment({ kind: "PAYMENT", orderId: null, domainName: null }),
    ).toBe("Protect subscription");
    expect(
      describePayment({
        kind: "PAYMENT",
        orderId: "o",
        domainName: "shop.example",
      }),
    ).toBe("Done for You: shop.example");
    expect(
      describePayment({
        kind: "REFUND",
        orderId: "o",
        domainName: "shop.example",
      }),
    ).toMatch(/^Refund: Done for You/);
  });
  it("maps status and tone, never calling a failed payment paid", () => {
    expect(paymentStatus({ kind: "PAYMENT", status: "SUCCEEDED" }).label).toBe(
      "Paid",
    );
    expect(paymentStatus({ kind: "PAYMENT", status: "FAILED" })).toEqual({
      label: "Failed",
      tone: "danger",
    });
    expect(paymentStatus({ kind: "REFUND", status: "REFUNDED" }).label).toBe(
      "Refunded",
    );
  });
});

describe("protected domain limits", () => {
  const base = {
    kind: "add" as const,
    tier: "PROTECT" as const,
    quantity: 25,
    protectedCount: 25,
    isOwner: true,
  };
  it("blocks going past the 25-domain maximum", () => {
    expect(describeProtectionChange({ ...base, maxQuantity: 25 }).blocked).toMatch(/at most 25/);
  });
  it("still lets the owner grow below the cap", () => {
    const r = describeProtectionChange({
      ...base,
      quantity: 3,
      protectedCount: 3,
    });
    expect(r.blocked).toBeNull();
    expect(r.needsQuantityIncrease).toBe(true);
  });
});

describe("checkout URL safety", () => {
  it("only follows https", () => {
    expect(isSafeCheckoutUrl("https://checkout.stripe.com/c/pay/x")).toBe(true);
    expect(isSafeCheckoutUrl("http://evil.example")).toBe(false);
    expect(isSafeCheckoutUrl("javascript:alert(1)")).toBe(false);
  });
});

const order = (status: OrderDetail["status"]): OrderDetail =>
  ({
    id: "o",
    status,
    progress: { percent: 0, stage: "", waitingOnCustomer: false },
    domainId: "d",
    domainName: "shop.example",
    amountMinor: 14900,
    currency: "GBP",
    createdAt: "2026-01-01T00:00:00Z",
    paidAt: null,
    job: null,
    beforeScan: null,
    afterScan: null,
    agreedFixes: [],
    agreedFixesApproval: null,
    platforms: [],
    authorisedAt: null,
    otherPlatformName: null,
    lastPaymentFailed: false,
    followUp: null,
    fixPlanSteps: [],
    completionReport: null,
    payments: [],
  }) as OrderDetail;

describe("Done for You checkout return", () => {
  it("shows pending, never success, when the redirect arrives before the webhook", () => {
    render(
      <CheckoutReturnNotice
        state="success"
        order={order("PENDING_PAYMENT")}
        pollExpired={false}
      />,
    );
    expect(screen.getByText("Payment pending")).toBeInTheDocument();
    expect(screen.queryByText("Payment confirmed")).toBeNull();
  });
  it("says so honestly when confirmation is late", () => {
    render(
      <CheckoutReturnNotice
        state="success"
        order={order("PENDING_PAYMENT")}
        pollExpired
      />,
    );
    expect(screen.getByText(/not received confirmation/i)).toBeInTheDocument();
  });
  it("shows success only after the backend reports the order paid", () => {
    render(
      <CheckoutReturnNotice
        state="success"
        order={order("PAID")}
        pollExpired={false}
      />,
    );
    expect(screen.getByText("Payment confirmed")).toBeInTheDocument();
  });
  it("treats a cancelled return as nothing charged", () => {
    render(
      <CheckoutReturnNotice
        state="canceled"
        order={order("PENDING_PAYMENT")}
        pollExpired={false}
      />,
    );
    expect(screen.getByText(/nothing was charged/i)).toBeInTheDocument();
  });
  it("ignores a forged success query for an unpaid cancelled order", () => {
    const { container } = render(
      <CheckoutReturnNotice
        state="success"
        order={order("CANCELLED")}
        pollExpired={false}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("order polling and labels", () => {
  it("polls only while something is in flight", () => {
    expect(shouldPollOrder(order("PENDING_PAYMENT"), true)).toBe(true);
    expect(shouldPollOrder(order("PENDING_PAYMENT"), false)).toBe(false);
    expect(shouldPollOrder(order("IN_PROGRESS"), false)).toBe(true);
    expect(shouldPollOrder(order("COMPLETED"), true)).toBe(false);
    expect(shouldPollOrder(undefined, true)).toBe(false);
  });
  it("has a label for every customer status", () => {
    expect(Object.keys(ORDER_STATUS_LABEL)).toHaveLength(8);
    expect(ORDER_STATUS_LABEL.PENDING_PAYMENT).toBe("Waiting for payment");
  });
});

describe("OrderDetailView handover form on refunds (P2-02)", () => {
  it.each(["REFUNDED", "PARTIALLY_REFUNDED"] as const)(
    "hides the handover form when order status is %s",
    (status) => {
      (useActiveWorkspace as jest.Mock).mockReturnValue({
        activeWorkspace: { id: "ws-1", name: "Shop", role: "OWNER" },
      });
      (useOrder as jest.Mock).mockReturnValue({
        isLoading: false,
        isError: false,
        data: {
          ...order(status),
          job: {
            status: "QUEUED",
            startedAt: null,
            completedAt: null,
            dnsHost: null,
            customerNotes: null,
          },
        },
      });
      render(<OrderDetailView orderId="o" />);
      expect(screen.queryByText(/Hand-over details/i)).toBeNull();
    },
  );
});

describe("PaymentHistory workspace switching (P2-03)", () => {
  it("resets cached pages and cursor when switching active workspace", () => {
    (useActiveWorkspace as jest.Mock).mockReturnValue({
      activeWorkspace: { id: "ws-1", name: "Shop One", role: "OWNER" },
    });
    (useInvoices as jest.Mock).mockReturnValue({
      isLoading: false,
      isError: false,
      data: [],
    });
    (usePayments as jest.Mock).mockImplementation(
      (wsId: string | null, cursor?: string) => ({
        isLoading: false,
        isError: false,
        isFetching: false,
        data:
          wsId === "ws-1" && !cursor
            ? {
                items: [
                  {
                    id: "pay-ws1-1",
                    amountMinor: 900,
                    currency: "GBP",
                    status: "SUCCEEDED",
                    kind: "PAYMENT",
                    receiptUrl: null,
                    createdAt: "2026-01-01T00:00:00Z",
                    subscriptionId: "sub-1",
                    orderId: null,
                    domainName: null,
                  },
                ],
                nextCursor: "cur-1",
              }
            : wsId === "ws-1" && cursor === "cur-1"
              ? { items: [], nextCursor: null }
              : {
                  items: [
                    {
                      id: "pay-ws2-1",
                      amountMinor: 14900,
                      currency: "GBP",
                      status: "SUCCEEDED",
                      kind: "PAYMENT",
                      receiptUrl: null,
                      createdAt: "2026-01-02T00:00:00Z",
                      subscriptionId: null,
                      orderId: "ord-2",
                      domainName: "ws2.example",
                    },
                  ],
                  nextCursor: null,
                },
      }),
    );

    const { rerender } = render(<PaymentHistory />);
    expect(screen.getByText("Protect subscription")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Load more/i }));

    (useActiveWorkspace as jest.Mock).mockReturnValue({
      activeWorkspace: { id: "ws-2", name: "Shop Two", role: "OWNER" },
    });
    rerender(<PaymentHistory />);

    expect(screen.getByText("Done for You: ws2.example")).toBeInTheDocument();
    expect(screen.queryByText("Protect subscription")).toBeNull();
  });
});
