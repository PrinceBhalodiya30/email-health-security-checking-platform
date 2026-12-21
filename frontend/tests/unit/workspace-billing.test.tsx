import { fireEvent, render, screen } from "@testing-library/react";
import type {
  BillingSummary,
  WorkspaceEntitlements,
} from "@/features/billing/api/billing.api";
import {
  WorkspaceBilling,
  SubscriptionNotices,
} from "@/features/billing/components/workspace-billing";

const mockUseWorkspaces = jest.fn();
const mockEntitlements = jest.fn();
const mockSummary = jest.fn();
const mockChangeMutate = jest.fn();

jest.mock("next/navigation", () => ({
  useParams: () => ({ workspaceId: "w1" }),
}));
jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useWorkspaces: () => mockUseWorkspaces(),
  useActiveWorkspace: () => ({ canManageWorkspace: true }),
}));
jest.mock("@/features/billing/use-billing", () => ({
  useEntitlements: () => mockEntitlements(),
  useBillingSummary: () => mockSummary(),
  useChangeQuantity: () => ({ isPending: false, mutate: mockChangeMutate }),
  useCancelProtect: () => ({ isPending: false, mutate: jest.fn() }),
  useSelectedDomains: () => ({ data: undefined }),
  useStartCheckout: () => ({ isPending: false, mutate: jest.fn() }),
  usePortalSession: () => ({ isPending: false, mutate: jest.fn() }),
  useReactivateProtect: () => ({ isPending: false, mutate: jest.fn() }),
  useCancelProtectNow: () => ({ isPending: false, mutate: jest.fn() }),
  useConfirmProtectCheckout: () => ({ isPending: false, mutate: jest.fn() }),
  useProtectIntent: () => ({ data: undefined }),
  useConfirmProtectIntent: () => ({ isPending: false, isError: false, mutate: jest.fn() }),
  useRetryProtectIntent: () => ({ isPending: false, isError: false, mutate: jest.fn() }),
  useCancelProtectIntent: () => ({ isPending: false, isError: false, mutate: jest.fn() }),
}));
jest.mock("@/features/billing/api/pricing.api", () => ({
  usePricing: () => ({
    loaded: true,
    isError: false,
    pricing: {
      currency: "GBP",
      protect: {
        unitAmountMinor: 900,
        interval: "month",
        maxDomains: 25,
        available: true,
      },
      doneForYou: { amountMinor: 14900, available: true },
      mode: "test",
    },
  }),
}));

const ent = (
  over: Partial<WorkspaceEntitlements> = {},
): WorkspaceEntitlements => ({
  workspaceId: "w1",
  tier: "FREE",
  maxSavedDomains: 25,
  manualScans: true,
  reportsAndHistory: true,
  scheduledMonitoring: false,
  continuousDmarc: false,
  lookalikeMonitoring: false,
  automatedAlerts: false,
  protectedDomainQuantity: 0,
  subscription: null,
  ...over,
});
const activeSub = {
  id: "s",
  status: "ACTIVE" as const,
  quantity: 2,
  currentPeriodEnd: "2027-01-10T00:00:00Z",
  cancelAtPeriodEnd: false,
  inGracePeriod: false,
  accessEndsAt: null,
  reason: "ACTIVE" as const,
};

function setup(
  role: string,
  entitlements: WorkspaceEntitlements,
  summary?: Partial<BillingSummary>,
) {
  mockUseWorkspaces.mockReturnValue({
    isLoading: false,
    data: { workspaces: [{ id: "w1", name: "Acme", role }] },
  });
  mockEntitlements.mockReturnValue({
    isLoading: false,
    isError: false,
    data: entitlements,
  });
  mockSummary.mockReturnValue({
    isError: false,
    data:
      role === "OWNER" || role === "ADMIN"
        ? {
            entitlements,
            usage: { savedDomains: 3, eligibleDomains: 2, protectedDomains: 1 },
            paymentsAvailable: true,
            ...summary,
          }
        : undefined,
  });
}

describe("WorkspaceBilling permissions", () => {
  it("OWNER on Free is sent to the domain picker, with no quantity box or direct checkout", () => {
    setup("OWNER", ent());
    render(<WorkspaceBilling />);
    expect(
      screen.getByRole("link", { name: "Choose domains to protect" }),
    ).toHaveAttribute("href", "/dashboard/protected-domains");
    expect(screen.queryByRole("button", { name: "Start Protect" })).toBeNull();
    expect(screen.queryByLabelText("Protected domains")).toBeNull();
    expect(screen.getByText("Free Check")).toBeInTheDocument();
  });

  it("shows the payments-unavailable notice to the OWNER and no fake success path", () => {
    setup("OWNER", ent(), { paymentsAvailable: false });
    render(<WorkspaceBilling />);
    expect(
      screen.getByText(/Payments are not available yet/),
    ).toBeInTheDocument();
    expect(screen.queryByText("Protect is active")).toBeNull();
  });

  it("shows the monthly amount, payment status and subscription management to the OWNER", () => {
    setup(
      "OWNER",
      ent({
        tier: "PROTECT",
        scheduledMonitoring: true,
        protectedDomainQuantity: 2,
        subscription: activeSub,
      }),
    );
    render(<WorkspaceBilling />);
    expect(screen.getByText("£18 (2 × £9)")).toBeInTheDocument();
    expect(screen.getByText("Paid and up to date")).toBeInTheDocument();
    expect(screen.getByText("Next billing date")).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: /manage payment method and invoices/i,
      }),
    ).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Reactivate subscription" }),
    ).toBeNull();
  });

  it("offers Reactivate only while a cancellation is scheduled", () => {
    setup(
      "OWNER",
      ent({
        tier: "PROTECT",
        scheduledMonitoring: true,
        protectedDomainQuantity: 2,
        subscription: { ...activeSub, cancelAtPeriodEnd: true },
      }),
    );
    render(<WorkspaceBilling />);
    expect(
      screen.getByRole("button", { name: "Reactivate subscription" }),
    ).toBeEnabled();
  });

  it("ADMIN never sees subscription management", () => {
    setup(
      "ADMIN",
      ent({
        tier: "PROTECT",
        scheduledMonitoring: true,
        protectedDomainQuantity: 2,
        subscription: activeSub,
      }),
    );
    render(<WorkspaceBilling />);
    expect(
      screen.queryByRole("button", { name: /manage payment method/i }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /cancel immediately/i }),
    ).toBeNull();
  });

  it("OWNER with Protect sees quantity and a single consolidated cancel action", () => {
    setup(
      "OWNER",
      ent({
        tier: "PROTECT",
        scheduledMonitoring: true,
        protectedDomainQuantity: 2,
        subscription: activeSub,
      }),
    );
    render(<WorkspaceBilling />);
    expect(
      screen.getByRole("button", { name: "Update quantity" }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: "Cancel subscription" }),
    ).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Cancel immediately" }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Cancel subscription" }),
    );
    expect(
      screen.getByRole("radio", { name: /Cancel at end of paid period/i }),
    ).toBeChecked();
    expect(
      screen.getByRole("radio", { name: /Cancel immediately/i }),
    ).toBeInTheDocument();
  });

  it("disables Subscription management actions when payments are unavailable", () => {
    setup(
      "OWNER",
      ent({
        tier: "PROTECT",
        scheduledMonitoring: true,
        protectedDomainQuantity: 2,
        subscription: activeSub,
      }),
      { paymentsAvailable: false },
    );
    render(<WorkspaceBilling />);
    expect(
      screen.getByRole("button", { name: /manage payment method/i }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Cancel subscription" }),
    ).toBeDisabled();
  });

  it("ADMIN is view-only", () => {
    setup("ADMIN", ent({ tier: "PROTECT", subscription: activeSub }));
    render(<WorkspaceBilling />);
    expect(screen.getByText("View only")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: /start protect|cancel subscription|update quantity/i,
      }),
    ).toBeNull();
  });

  it("MEMBER gets a clear no-permission message and no billing controls", () => {
    setup("MEMBER", ent());
    render(<WorkspaceBilling />);
    expect(
      screen.getByText(/managed by the workspace owner/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("SubscriptionNotices", () => {
  it("past due inside grace", () => {
    render(
      <SubscriptionNotices
        e={ent({
          subscription: {
            ...activeSub,
            status: "PAST_DUE",
            inGracePeriod: true,
            accessEndsAt: "2027-01-17T00:00:00Z",
            reason: "PAST_DUE_IN_GRACE",
          },
        })}
      />,
    );
    expect(screen.getByText("Payment past due")).toBeInTheDocument();
  });
  it("past due after grace shows paused notice", () => {
    render(
      <SubscriptionNotices
        e={ent({
          subscription: {
            ...activeSub,
            status: "PAST_DUE",
            reason: "PAST_DUE_GRACE_EXPIRED",
          },
        })}
      />,
    );
    expect(
      screen.getByText(/paused because of a payment problem/i),
    ).toBeInTheDocument();
  });
  it("cancellation shows the effective date", () => {
    render(
      <SubscriptionNotices
        e={ent({ subscription: { ...activeSub, cancelAtPeriodEnd: true } })}
      />,
    );
    expect(screen.getByText("Cancellation scheduled")).toBeInTheDocument();
    expect(screen.getByText(/stays active until/i)).toBeInTheDocument();
  });
  it("payment pending", () => {
    render(
      <SubscriptionNotices
        e={ent({
          subscription: {
            ...activeSub,
            status: "INCOMPLETE",
            reason: "STATE_NOT_ENTITLED",
          },
        })}
      />,
    );
    expect(screen.getByText("Payment pending")).toBeInTheDocument();
  });
});

import { CheckoutReturnNotice } from "@/features/billing/components/workspace-billing";

describe("CheckoutReturnNotice", () => {
  it("says payment is pending until the backend confirms Protect", () => {
    render(
      <CheckoutReturnNotice state="success" e={ent()} pollExpired={false} />,
    );
    expect(screen.getByText("Payment pending")).toBeInTheDocument();
    expect(screen.queryByText("Protect is active")).toBeNull();
  });
  it("only claims success when the backend entitlement says PROTECT", () => {
    render(
      <CheckoutReturnNotice
        state="success"
        e={ent({ tier: "PROTECT", subscription: activeSub })}
        pollExpired={false}
      />,
    );
    expect(screen.getByText("Protect is active")).toBeInTheDocument();
  });
  it("explains a canceled checkout and a long wait", () => {
    const { rerender } = render(
      <CheckoutReturnNotice state="canceled" e={ent()} pollExpired={false} />,
    );
    expect(screen.getByText(/Nothing was charged/)).toBeInTheDocument();
    rerender(<CheckoutReturnNotice state="success" e={ent()} pollExpired />);
    expect(screen.getByText(/not received confirmation/i)).toBeInTheDocument();
  });
  it("shows quantity, monthly price and next actions once Protect is confirmed", () => {
    render(
      <CheckoutReturnNotice
        state="success"
        e={ent({ tier: "PROTECT", subscription: activeSub })}
        pollExpired={false}
        unitMinor={900}
      />,
    );
    expect(screen.getByText("What you now have")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Choose protected domains" }),
    ).toHaveAttribute("href", "/dashboard/protected-domains");
  });
  it("explains a failed payment without claiming protection", () => {
    render(
      <CheckoutReturnNotice
        state="success"
        e={ent({
          subscription: { ...activeSub, status: "INCOMPLETE_EXPIRED" },
        })}
        pollExpired={false}
      />,
    );
    expect(
      screen.getByText("Your payment did not go through"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Protect is active")).toBeNull();
  });
  it("renders nothing without a return state", () => {
    const { container } = render(
      <CheckoutReturnNotice state={null} e={ent()} pollExpired={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("WorkspaceBilling canceled status card", () => {
  it("hides next billing date and shows 0 protected-domain quantity when canceled", () => {
    setup(
      "OWNER",
      ent({
        tier: "FREE",
        protectedDomainQuantity: 0,
        subscription: {
          ...activeSub,
          status: "CANCELED",
          quantity: 1,
          cancelAtPeriodEnd: false,
          reason: "STATE_NOT_ENTITLED",
        },
      }),
      { usage: { savedDomains: 2, eligibleDomains: 2, protectedDomains: 0 } },
    );
    render(<WorkspaceBilling />);
    expect(screen.queryByText("Next billing date")).toBeNull();
    expect(screen.queryByText("Access ends")).toBeNull();
    const qtyTerm = screen.getByText("Protected-domain quantity");
    expect(qtyTerm.nextElementSibling).toHaveTextContent("0");
    const amountTerm = screen.getByText("Monthly amount");
    expect(amountTerm.nextElementSibling).toHaveTextContent("£0");
  });
});

describe("WorkspaceBilling quantity change payment handling", () => {
  const protectEnt = () =>
    ent({
      tier: "PROTECT",
      scheduledMonitoring: true,
      protectedDomainQuantity: 2,
      subscription: activeSub,
    });
  const submit = (qty: string) => {
    setup("OWNER", protectEnt());
    render(<WorkspaceBilling />);
    fireEvent.change(screen.getByLabelText("Protected domains"), {
      target: { value: qty },
    });
    fireEvent.click(screen.getByRole("button", { name: "Update quantity" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm change" }));
  };
  const resolveWith = (res: unknown) =>
    mockChangeMutate.mockImplementation(
      (_q: number, o: { onSuccess: (r: unknown) => void }) => o.onSuccess(res),
    );

  beforeEach(() => mockChangeMutate.mockReset());

  it("an increase explains the immediate charge before confirming", () => {
    setup("OWNER", protectEnt());
    render(<WorkspaceBilling />);
    fireEvent.change(screen.getByLabelText("Protected domains"), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Update quantity" }));
    expect(
      screen.getByText(/review and confirm the new quantity/i),
    ).toBeInTheDocument();
  });

  it("a decrease says nothing is charged", () => {
    setup("OWNER", protectEnt());
    render(<WorkspaceBilling />);
    fireEvent.change(screen.getByLabelText("Protected domains"), {
      target: { value: "1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Update quantity" }));
    expect(screen.getByText(/Nothing is charged now/i)).toBeInTheDocument();
  });

  it("shows success only when the change was applied", () => {
    resolveWith({ quantityChange: { status: "APPLIED" } });
    submit("3");
    expect(
      screen.getByText("Protected-domain quantity is now 3."),
    ).toBeInTheDocument();
  });

  it("does not report success when confirmation is required and no Stripe page exists", () => {
    resolveWith({
      quantityChange: {
        status: "REQUIRES_PAYMENT",
        requestedQuantity: 3,
        paymentUrl: null,
      },
    });
    submit("3");
    expect(screen.queryByText(/quantity is now/)).toBeNull();
    expect(
      screen.getByText(/Confirm and pay on Stripe|no Stripe confirmation page/),
    ).toBeInTheDocument();
  });

  it("does not report success when payment is required with a Stripe payment page", () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined); // jsdom: navigation not implemented
    resolveWith({
      quantityChange: {
        status: "REQUIRES_PAYMENT",
        requestedQuantity: 3,
        paymentUrl: "https://billing.stripe.com/p/session/x",
      },
    });
    submit("3");
    expect(screen.queryByText(/quantity is now/)).toBeNull();
    expect(screen.getByText(/Redirecting you to Stripe/)).toBeInTheDocument();
    jest.restoreAllMocks();
  });
});
