import { render, screen } from "@testing-library/react";
import { OverviewPlanStatus, recentlyCompleted } from "@/features/billing/components/overview-status";

const mockRole = { current: "OWNER" };
const mockEnt = { current: null as unknown };
const mockOrders = { current: [] as unknown[] };
const mockUnread = { current: 0 };
const mockMonitoring = { current: undefined as unknown };

jest.mock("@/features/domains/use-monitoring-summary", () => ({
  useMonitoringSummary: () => ({ data: mockMonitoring.current }),
}));

jest.mock("@/features/auth/use-auth", () => ({
  useAuthSession: () => ({ data: { id: "u1" } }),
}));
jest.mock("@/features/notifications/use-unread-alerts", () => ({
  useUnreadAlertCount: () => ({ data: { unreadCount: mockUnread.current } }),
}));

jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useActiveWorkspace: () => ({ activeWorkspace: { id: "w1" }, role: mockRole.current }),
}));
jest.mock("@/features/billing/use-billing", () => ({
  useEntitlements: () => ({ data: mockEnt.current ?? undefined }),
}));
jest.mock("@/features/done-for-you/use-done-for-you", () => ({
  useOrders: () => ({ data: mockOrders.current }),
}));

const order = (over: Record<string, unknown>) => ({
  id: "o1",
  status: "IN_PROGRESS",
  domainName: "shop.example",
  progress: { stage: "Applying DNS changes", percent: 50, waitingOnCustomer: false },
  ...over,
});

beforeEach(() => {
  mockRole.current = "OWNER";
  mockEnt.current = { tier: "FREE", subscription: null };
  mockOrders.current = [];
  mockUnread.current = 0;
  mockMonitoring.current = undefined;
});

describe("OverviewPlanStatus", () => {
  it("renders nothing for a Free workspace with no open orders", () => {
    const { container } = render(<OverviewPlanStatus />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists open Done for You orders with their stage and links to the detail page", () => {
    mockOrders.current = [order({})];
    render(<OverviewPlanStatus />);
    expect(screen.getByText("shop.example")).toBeInTheDocument();
    expect(screen.getByText("Applying DNS changes")).toBeInTheDocument();
    expect(screen.queryByText("Recently completed")).toBeNull();
    expect(screen.getByRole("link", { name: /shop\.example/ })).toHaveAttribute("href", "/dashboard/orders/o1");
  });

  it("shows progress and flags an order that is waiting on the customer", () => {
    mockOrders.current = [
      order({ progress: { stage: "Waiting for DNS access", percent: 40, waitingOnCustomer: true } }),
    ];
    render(<OverviewPlanStatus />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "40");
    expect(screen.getByText("We need a reply from you")).toBeInTheDocument();
    expect(screen.getByText("Done for You needs your input")).toBeInTheDocument();
  });

  it("does not claim work has started for an unpaid order", () => {
    mockOrders.current = [order({ status: "PENDING_PAYMENT", progress: { stage: "Waiting", percent: 0, waitingOnCustomer: false } })];
    render(<OverviewPlanStatus />);
    expect(screen.getByText(/Not started: complete payment/)).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("shows a recently completed order with a link to its report, apart from open ones", () => {
    const now = new Date().toISOString();
    mockOrders.current = [order({}), order({ id: "o2", status: "COMPLETED", domainName: "done.example", paidAt: now, createdAt: now })];
    render(<OverviewPlanStatus />);
    expect(screen.getByText("Recently completed")).toBeInTheDocument();
    expect(screen.getByText("done.example")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View completion report" })).toHaveAttribute("href", "/dashboard/orders/o2");
  });

  it("drops completed orders older than 30 days and keeps only the two newest", () => {
    const day = 24 * 60 * 60 * 1000;
    const now = Date.parse("2026-06-30T00:00:00Z");
    const at = (d: number) => new Date(now - d * day).toISOString();
    const make = (id: string, d: number) => order({ id, status: "COMPLETED", paidAt: at(d), createdAt: at(d) });
    const out = recentlyCompleted(
      [make("old", 45), make("a", 10), make("b", 2), make("c", 5)] as never,
      now,
    );
    expect(out.map((o) => o.id)).toEqual(["b", "c"]);
  });

  it("states Protect is active only from the backend-confirmed tier", () => {
    mockEnt.current = { tier: "PROTECT", subscription: { status: "ACTIVE", inGracePeriod: false, quantity: 3 } };
    render(<OverviewPlanStatus />);
    expect(screen.getByText("Protect is active")).toBeInTheDocument();
    expect(screen.getByText(/for 3 domains/)).toBeInTheDocument();
    expect(screen.getByText("No unread security alerts")).toBeInTheDocument();
  });

  it("shows how many protected domains are being checked and what needs attention", () => {
    mockEnt.current = { tier: "PROTECT", subscription: { status: "ACTIVE", inGracePeriod: false, quantity: 3 } };
    mockMonitoring.current = {
      monitoredDomains: 3,
      activeDomains: 2,
      pausedDomains: 0,
      needsAttentionDomains: 1,
      nextCheckAt: null,
      lastCheckedAt: null,
    };
    render(<OverviewPlanStatus />);
    expect(screen.getByText(/2 of 3 monitored domains are being checked/)).toBeInTheDocument();
    expect(screen.getByText(/1 needs attention/)).toBeInTheDocument();
  });

  it("summarises unread security alerts for Protect workspaces", () => {
    mockEnt.current = { tier: "PROTECT", subscription: { status: "ACTIVE", inGracePeriod: false, quantity: 1 } };
    mockUnread.current = 2;
    render(<OverviewPlanStatus />);
    expect(screen.getByText("2 unread security alerts")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View alerts" })).toHaveAttribute("href", "/dashboard/notifications");
  });

  it("warns about a payment problem and a pending payment, and never claims Protect then", () => {
    mockEnt.current = { tier: "FREE", subscription: { status: "INCOMPLETE", inGracePeriod: false, quantity: 2 } };
    const first = render(<OverviewPlanStatus />);
    expect(screen.getByText("Protect payment pending")).toBeInTheDocument();
    expect(screen.queryByText("Protect is active")).toBeNull();
    first.unmount();
    mockEnt.current = { tier: "PROTECT", subscription: { status: "PAST_DUE", inGracePeriod: true, quantity: 2 } };
    render(<OverviewPlanStatus />);
    expect(screen.getByText("Your Protect payment needs attention")).toBeInTheDocument();
  });

  it("shows nothing to members and viewers", () => {
    mockRole.current = "MEMBER";
    mockOrders.current = [order({})];
    const { container } = render(<OverviewPlanStatus />);
    expect(container).toBeEmptyDOMElement();
  });
});
