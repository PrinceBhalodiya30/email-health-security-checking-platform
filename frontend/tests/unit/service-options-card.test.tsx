import { render, screen } from "@testing-library/react";
import { ServiceOptionsCard } from "@/features/billing/components/service-options-card";

const orders = jest.fn();
jest.mock("@/features/done-for-you/use-done-for-you", () => ({
  useOrders: () => orders(),
}));
jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useActiveWorkspace: () => ({
    activeWorkspace: { id: "ws-1" },
    canManageWorkspace: true,
  }),
}));
jest.mock("@/features/billing/use-billing", () => ({
  useEntitlements: () => ({ data: { tier: "FREE" } }),
}));
jest.mock("@/features/billing/api/pricing.api", () => ({
  usePricing: () => ({
    pricing: {
      protect: { unitAmountMinor: 900 },
      doneForYou: { amountMinor: 14900 },
    },
  }),
}));

const order = (domainId: string, status = "PAID") => ({
  id: `o-${domainId}`,
  domainId,
  status,
});

describe("ServiceOptionsCard Done for You offer", () => {
  it("keeps offering Done for You while any verified domain has no order", () => {
    orders.mockReturnValue({ isPending: false, data: [order("d1")] });
    render(<ServiceOptionsCard verifiedDomainIds={["d1", "d2"]} />);
    expect(screen.getByRole("heading", { name: "Done for You" })).toBeInTheDocument();
  });

  it("hides it only when every verified domain is covered", () => {
    orders.mockReturnValue({
      isPending: false,
      data: [order("d1"), order("d2", "COMPLETED")],
    });
    render(<ServiceOptionsCard verifiedDomainIds={["d1", "d2"]} />);
    expect(screen.queryByRole("heading", { name: "Done for You" })).toBeNull();
  });

  it("does not count unpaid or refunded orders as coverage, and always shows without a full list", () => {
    orders.mockReturnValue({
      isPending: false,
      data: [order("d1", "PENDING_PAYMENT"), order("d2", "REFUNDED")],
    });
    const { rerender } = render(
      <ServiceOptionsCard verifiedDomainIds={["d1", "d2"]} />,
    );
    expect(screen.getByRole("heading", { name: "Done for You" })).toBeInTheDocument();
    orders.mockReturnValue({ isPending: false, data: [order("d1")] });
    rerender(<ServiceOptionsCard />);
    expect(screen.getByRole("heading", { name: "Done for You" })).toBeInTheDocument();
  });
});
