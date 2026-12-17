import { render, screen, within } from "@testing-library/react";
import { DashboardSidebar } from "@/components/layout/dashboard-sidebar";

const state = {
  role: "OWNER" as string | null,
  ent: undefined as unknown,
  domains: 1 as number | undefined,
  unread: 0,
};

jest.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));
jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: state.domains === undefined ? undefined : { total: state.domains } }),
}));
jest.mock("@/features/auth/use-auth", () => ({ useAuthSession: () => ({ data: { id: "u1" } }) }));
jest.mock("@/features/notifications/use-unread-alerts", () => ({
  useUnreadAlertCount: () => ({ data: { unreadCount: state.unread } }),
}));
jest.mock("@/features/billing/use-billing", () => ({ useEntitlements: () => ({ data: state.ent }) }));
jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useActiveWorkspace: () => ({ role: state.role, activeWorkspace: { id: "w1" } }),
}));

const FREE = { tier: "FREE", scheduledMonitoring: false, continuousDmarc: false, automatedAlerts: false, subscription: null };
const PROTECT = {
  tier: "PROTECT",
  scheduledMonitoring: true,
  continuousDmarc: true,
  automatedAlerts: true,
  subscription: { status: "ACTIVE", inGracePeriod: false },
};

function labels(): string[] {
  render(<DashboardSidebar />);
  const nav = screen.getByRole("navigation", { name: "Dashboard navigation" });
  return within(nav)
    .getAllByRole("link")
    .map((a) => (a.textContent ?? "").replace("Upgrade", "").replace("Payment due", "").trim());
}

beforeEach(() => {
  state.role = "OWNER";
  state.ent = FREE;
  state.domains = 1;
  state.unread = 0;
});

describe("dashboard sidebar by role and plan", () => {
  it("fresh Free owner: a short list with one Protect upgrade entry, no alerts, no tools", () => {
    state.domains = 0;
    expect(labels()).toEqual([
      "Overview",
      "Domains",
      "Scans & reports",
      "Protect",
      "Done for You",
      "Billing & plans",
      "Settings",
    ]);
  });

  it("Free owner with a domain also gets the Trust badge, and nothing is locked", () => {
    const l = labels();
    expect(l).toContain("Trust badge");
    for (const gone of ["Cloudflare", "DMARC", "Fix recommendations"]) expect(l).not.toContain(gone);
    expect(screen.queryByText(/Requires Protect/)).toBeNull();
  });

  it("Protect owner: Protected domains and Security alerts replace the upgrade entry", () => {
    state.ent = PROTECT;
    const l = labels();
    expect(l).toEqual(expect.arrayContaining(["Protected domains", "Security alerts"]));
    expect(l).not.toContain("Protect");
    expect(new Set(l).size).toBe(l.length);
  });

  it("Free workspace keeps alerts reachable only when some already exist", () => {
    state.unread = 3;
    expect(labels().some((x) => x.startsWith("Security alerts"))).toBe(true);
  });

  it("member: no billing, Done for You, upgrade or cloudflare; sees the read-only pages", () => {
    state.role = "MEMBER";
    state.ent = PROTECT;
    const l = labels();
    expect(l).toEqual(expect.arrayContaining(["Overview", "Domains", "Scans & reports", "Security alerts", "Settings"]));
    for (const hidden of ["Billing & plans", "Done for You", "Protect", "Protected domains", "Cloudflare"]) {
      expect(l).not.toContain(hidden);
    }
  });

  it("viewer on Free sees no purchase paths", () => {
    state.role = "VIEWER";
    const l = labels();
    for (const hidden of ["Billing & plans", "Done for You", "Protect"]) expect(l).not.toContain(hidden);
  });

  it("unknown entitlements show neither Protect entry (nothing is claimed while loading)", () => {
    state.ent = undefined;
    const l = labels();
    expect(l).not.toContain("Protect");
    expect(l).not.toContain("Protected domains");
  });
});
