import { fireEvent, render, screen } from "@testing-library/react";
import { ProtectSetup } from "@/features/billing/components/protect-setup";
import { loadProtectSelection } from "@/features/billing/protect-selection";

const mockRole = { current: "OWNER" };
const mockCheckout = jest.fn();
const mockSub = { current: null as null | { status: string } };

jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useActiveWorkspace: () => ({ activeWorkspace: { id: "w1", name: "Acme" }, role: mockRole.current }),
}));
jest.mock("@/features/billing/use-billing", () => ({
  useEntitlements: () => ({ data: { subscription: mockSub.current } }),
  useBillingSummary: () => ({ data: { paymentsAvailable: true } }),
  useStartCheckout: () => ({ isPending: false, mutate: mockCheckout }),
}));
jest.mock("@/features/billing/api/pricing.api", () => ({
  usePricing: () => ({
    pricing: {
      currency: "GBP",
      protect: { unitAmountMinor: 900, interval: "month", maxDomains: 25, available: true },
      doneForYou: { amountMinor: 14900, available: true },
      mode: "test",
    },
  }),
}));

const domains = [
  { id: "d1", name: "a.com", isVerified: true },
  { id: "d2", name: "b.com", isVerified: true },
  { id: "d3", name: "c.com", isVerified: false },
];

beforeEach(() => {
  window.sessionStorage.clear();
  mockCheckout.mockReset();
  mockRole.current = "OWNER";
  mockSub.current = null;
});

describe("ProtectSetup", () => {
  it("lists verified domains only as choices and shows the running monthly price", () => {
    render(<ProtectSetup domains={domains} savedTotal={3} />);
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.getByText(/0 domains selected/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review and continue" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/a\.com/));
    fireEvent.click(screen.getByLabelText(/b\.com/));
    expect(screen.getByText(/2 domains selected · £18 per month/)).toBeInTheDocument();
    expect(screen.getByText(/not verified yet/)).toBeInTheDocument();
  });

  it("does not start checkout until the review is confirmed, then uses the selected count", () => {
    render(<ProtectSetup domains={domains} savedTotal={3} />);
    fireEvent.click(screen.getByLabelText(/a\.com/));
    fireEvent.click(screen.getByLabelText(/b\.com/));
    fireEvent.click(screen.getByRole("button", { name: "Review and continue" }));
    expect(mockCheckout).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
    expect(mockCheckout).toHaveBeenCalledTimes(1);
    expect(mockCheckout.mock.calls[0][0]).toEqual({
      quantity: 2,
      domainIds: expect.arrayContaining(["d1", "d2"]),
    });
    expect(loadProtectSelection("w1").sort()).toEqual(["d1", "d2"]);
  });

  it("non-owners cannot start Protect", () => {
    mockRole.current = "MEMBER";
    render(<ProtectSetup domains={domains} savedTotal={3} />);
    expect(screen.getByText(/Only the workspace owner/)).toBeInTheDocument();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("points an existing subscriber to Billing instead of a second checkout", () => {
    mockSub.current = { status: "ACTIVE" };
    render(<ProtectSetup domains={domains} savedTotal={3} />);
    expect(screen.getByRole("link", { name: "Open billing" })).toHaveAttribute("href", "/dashboard/billing");
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("explains when there is nothing verified to protect", () => {
    render(<ProtectSetup domains={[domains[2]]} savedTotal={1} />);
    expect(screen.getByText("No verified domains yet")).toBeInTheDocument();
  });

  describe("preselect from a report (?domainId=)", () => {
    const setSearch = (q: string) => window.history.replaceState({}, "", `/dashboard/protected-domains${q}`);
    afterEach(() => setSearch(""));

    it("preselects the verified domain from the link and still requires review before checkout", () => {
      setSearch("?domainId=d2");
      render(<ProtectSetup domains={domains} savedTotal={3} />);
      expect(screen.getByLabelText(/b\.com/)).toBeChecked();
      expect(screen.getByLabelText(/a\.com/)).not.toBeChecked();
      expect(screen.getByText(/b\.com is selected from your report/)).toBeInTheDocument();
      expect(screen.getByText(/1 domain selected/)).toBeInTheDocument();
      expect(mockCheckout).not.toHaveBeenCalled();
    });

    it("ignores an unverified or unknown domain id", () => {
      setSearch("?domainId=d3");
      const first = render(<ProtectSetup domains={domains} savedTotal={3} />);
      expect(screen.getByText(/0 domains selected/)).toBeInTheDocument();
      first.unmount();
      setSearch("?domainId=other-workspace-domain");
      render(<ProtectSetup domains={domains} savedTotal={3} />);
      expect(screen.getByText(/0 domains selected/)).toBeInTheDocument();
      expect(screen.queryByText(/selected from your report/)).toBeNull();
    });

    it("does not preselect for a non-owner", () => {
      setSearch("?domainId=d1");
      mockRole.current = "MEMBER";
      render(<ProtectSetup domains={domains} savedTotal={3} />);
      expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    });
  });
});
