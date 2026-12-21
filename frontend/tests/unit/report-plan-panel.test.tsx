import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ReportPlanPanel } from "@/features/reports/components/report-plan-panel";
import {
  checksNeedingAttention,
  domainOrderReadiness,
  findingActions,
  findingSeverity,
  openOrderForDomain,
  reportCondition,
  summariseChecks,
  topRecommendationTitles,
} from "@/features/reports/utils/plan-panel";
import type { PublicScanReportResponse } from "@/types/public-scan";

type Tier = "FREE" | "PROTECT";
const mockRole = { current: "OWNER" };
const mockEnt = {
  current: { data: { tier: "FREE" as Tier, maxSavedDomains: 25, subscription: null as null | { status: string } } } as Record<string, unknown>,
};
const mockRefetch = jest.fn();
const mockPricing = { current: { loaded: true, isError: false, protectAvailable: true } };
const mockDomains = { current: [{ id: "d1", name: "shop.example", isVerified: true }] };
const mockMonitoring = { current: { enabled: true, active: true } as { enabled: boolean; active: boolean } | "error" };
const mockOrders = { current: [] as Array<{ id: string; status: string; domainId: string | null; domainName: string | null }> };

jest.mock("@/lib/api/client", () => ({
  apiRequest: (url: string) => {
    if (url.includes("/monitoring")) {
      return mockMonitoring.current === "error" ? Promise.reject(new Error("x")) : Promise.resolve(mockMonitoring.current);
    }
    return Promise.resolve({ items: mockDomains.current, total: mockDomains.current.length });
  },
}));
jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useActiveWorkspace: () => ({ activeWorkspace: { id: "w1", name: "Acme" }, role: mockRole.current }),
}));
jest.mock("@/features/billing/use-billing", () => ({
  useEntitlements: () => ({ isLoading: false, isError: false, refetch: mockRefetch, ...mockEnt.current }),
}));
jest.mock("@/features/billing/api/pricing.api", () => ({
  usePricing: () => ({
    loaded: mockPricing.current.loaded,
    isError: mockPricing.current.isError,
    pricing: {
      protect: { unitAmountMinor: 900, maxDomains: 25, available: mockPricing.current.protectAvailable },
      doneForYou: { amountMinor: 14900, available: true },
    },
  }),
}));
jest.mock("@/features/done-for-you/use-done-for-you", () => ({
  useOrders: () => ({ data: mockOrders.current }),
}));

const check = (checkType: string, status: string) =>
  ({ checkType, status }) as unknown as PublicScanReportResponse["checks"][number];
const rec = (title: string, severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL", affectedCheck = "SPF") =>
  ({ title, severity, affectedCheck }) as unknown as PublicScanReportResponse["recommendations"][number];

function report(over: Partial<PublicScanReportResponse> = {}): PublicScanReportResponse {
  return {
    scanId: "s1",
    domain: "shop.example",
    status: "COMPLETE",
    checks: [check("SPF", "FAIL"), check("DMARC", "WARNING"), check("MX", "PASS"), check("BIMI", "FAIL")],
    recommendations: [rec("Add DMARC", "MEDIUM", "DMARC"), rec("Fix SPF", "CRITICAL", "SPF")],
    ...over,
  } as PublicScanReportResponse;
}

function renderPanel(r: PublicScanReportResponse) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ReportPlanPanel report={r} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockRole.current = "OWNER";
  mockEnt.current = { data: { tier: "FREE", maxSavedDomains: 25, subscription: null } };
  mockPricing.current = { loaded: true, isError: false, protectAvailable: true };
  mockDomains.current = [{ id: "d1", name: "shop.example", isVerified: true }];
  mockMonitoring.current = { enabled: true, active: true };
  mockOrders.current = [];
  mockRefetch.mockReset();
});

describe("plan panel helpers", () => {
  it("counts only actionable checks and ignores BIMI", () => {
    expect(checksNeedingAttention(report().checks).map((c) => c.checkType)).toEqual(["SPF", "DMARC"]);
  });
  it("orders top recommendations by severity", () => {
    expect(topRecommendationTitles(report().recommendations)).toEqual(["Fix SPF", "Add DMARC"]);
  });
  it("requires the domain to be saved and verified before Done for You", () => {
    expect(domainOrderReadiness("Shop.Example", mockDomains.current)).toEqual({ kind: "ready", domainId: "d1" });
    expect(domainOrderReadiness("x.com", mockDomains.current)).toEqual({ kind: "not-saved" });
    expect(domainOrderReadiness("a.com", [{ id: "d2", name: "a.com", isVerified: false }])).toEqual({
      kind: "unverified",
      domainId: "d2",
    });
  });
  it("keeps passed, failed, warning and unassessed apart", () => {
    const s = summariseChecks([
      check("SPF", "FAIL"),
      check("DKIM", "NOT_ASSESSED"),
      check("DNSSEC", "SKIPPED"),
      check("MX", "PASS"),
      check("CAA", "WARN"),
      check("BIMI", "FAIL"),
    ]);
    expect(s).toEqual({ failed: 1, warnings: 1, passed: 1, unassessed: 2 });
  });
  it("never calls an all-unassessed report clean", () => {
    expect(reportCondition(summariseChecks([check("SPF", "NOT_ASSESSED"), check("MX", "SKIPPED")]))).toBe("unassessed");
    expect(reportCondition(summariseChecks([check("SPF", "PASS"), check("MX", "NOT_ASSESSED")]))).toBe("clean");
    expect(reportCondition(summariseChecks([check("SPF", "WARNING")]))).toBe("issues");
  });
  it("is severity-aware: warnings alone are minor, serious needs critical/high", () => {
    const sev = (checks: string[][], recs: Array<ReturnType<typeof rec>>) =>
      findingSeverity(summariseChecks(checks.map(([t, s]) => check(t, s))), recs);
    expect(sev([["SPF", "WARNING"]], [rec("a", "CRITICAL")])).toBe("minor");
    expect(sev([["SPF", "FAIL"]], [rec("a", "LOW")])).toBe("standard");
    expect(sev([["SPF", "FAIL"]], [rec("a", "HIGH")])).toBe("serious");
    expect(sev([["SPF", "FAIL"], ["DMARC", "FAIL"]], [rec("a", "CRITICAL"), rec("b", "HIGH")])).toBe("multiple");
    expect(sev([["SPF", "PASS"]], [])).toBe("none");
  });
  it("maps findings to wizard-supported actions and qualifies Done for You scope", () => {
    const a = findingActions(
      [check("SPF", "FAIL"), check("DNSSEC", "FAIL"), check("CAA", "WARNING"), check("LOOKALIKE_DOMAINS", "WARNING"), check("MX", "FAIL")],
      [rec("a", "CRITICAL", "SPF"), rec("b", "HIGH", "DNSSEC"), rec("c", "CRITICAL", "CAA"), rec("d", "LOW", "MX")],
    );
    expect(a.find((x) => x.checkType === "SPF")).toMatchObject({ wizardSupported: true, offerDoneForYou: true, scopeNote: null });
    expect(a.find((x) => x.checkType === "DNSSEC")).toMatchObject({ offerDoneForYou: true });
    expect(a.find((x) => x.checkType === "DNSSEC")?.scopeNote).toMatch(/registrar/);
    // A failed check whose own recommendation is only LOW does not get a Done for You push.
    expect(a.find((x) => x.checkType === "MX")?.offerDoneForYou).toBe(false);
    expect(a.find((x) => x.checkType === "CAA")).toMatchObject({ wizardSupported: true, offerDoneForYou: false });
    expect(a.find((x) => x.checkType === "LOOKALIKE_DOMAINS")).toMatchObject({ wizardSupported: false, offerDoneForYou: false });
  });
  it("finds an open order only for this domain and ignores finished ones", () => {
    const orders = [
      { id: "o1", status: "COMPLETED", domainId: "d1", domainName: "shop.example" },
      { id: "o2", status: "IN_PROGRESS", domainId: "d9", domainName: "other.com" },
      { id: "o3", status: "PAID", domainId: "d1", domainName: "shop.example" },
    ];
    expect(openOrderForDomain(orders, "Shop.Example", "d1")?.id).toBe("o3");
    expect(openOrderForDomain(orders.slice(0, 2), "shop.example", "d1")).toBeNull();
  });
});

describe("ReportPlanPanel: findings", () => {
  it("one critical finding: shows all plans, recommends Done for You, links a preselected Protect", async () => {
    renderPanel(report());
    expect(await screen.findByRole("link", { name: "Order for shop.example" })).toHaveAttribute(
      "href",
      "/dashboard/orders/new?domainId=d1",
    );
    expect(screen.getByText("Your options for these 2 findings")).toBeInTheDocument();
    expect(screen.getByText("Worth considering")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Open the Fix Wizard" })[0]).toHaveAttribute("href", "/dashboard/fix-wizard/s1");
    expect(screen.getByText("£0")).toBeInTheDocument();
    expect(screen.getByText("£149")).toBeInTheDocument();
    expect(screen.getByText("£9")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Protect shop.example" })).toHaveAttribute(
      "href",
      "/dashboard/protected-domains?domainId=d1",
    );
    expect(screen.getByText(/Starts only after your payment is confirmed/)).toBeInTheDocument();
    expect(screen.getByText(/may be outside what we can fix/)).toBeInTheDocument();
    expect(screen.getByText(/does not repair problems that already exist/)).toBeInTheDocument();
    expect(screen.getByText(/up to 25 protected domains/)).toBeInTheDocument();
    expect(screen.getByText(/Not included: scheduled monitoring or automatic fake-email \(DMARC\) monitoring/)).toBeInTheDocument();
    expect(screen.getByText(/Up to 25 domains per workspace/)).toBeInTheDocument();
  });

  it("per-finding actions link supported findings to the Fix Wizard and offer Done for You for serious ones", async () => {
    renderPanel(report());
    await screen.findByRole("link", { name: "Order for shop.example" });
    const list = screen.getByRole("list", { name: "Next step for each finding" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByRole("link", { name: /Fix it yourself in the Fix Wizard/ })).toHaveAttribute("href", "/dashboard/fix-wizard/s1?check=SPF");
    expect(within(items[1]).getByRole("link", { name: /Fix it yourself in the Fix Wizard/ })).toHaveAttribute("href", "/dashboard/fix-wizard/s1?check=DMARC");
    expect(within(items[0]).getByRole("link", { name: "Or ask us to do it" })).toHaveAttribute("href", "/dashboard/orders/new?domainId=d1");
    // The warning gets a self-fix action but no Done for You push.
    expect(within(items[1]).queryByRole("link", { name: "Or ask us to do it" })).toBeNull();
  });

  it("multiple critical findings: says hands-on help may save time", async () => {
    renderPanel(
      report({
        checks: [check("SPF", "FAIL"), check("DMARC", "FAIL"), check("DKIM", "FAIL")],
        recommendations: [rec("Fix SPF", "CRITICAL", "SPF"), rec("Add DMARC", "HIGH", "DMARC")],
      }),
    );
    expect(await screen.findByText(/several findings are serious/)).toBeInTheDocument();
    expect(screen.getByText("Worth considering")).toBeInTheDocument();
  });

  it("warnings only: no Done for You card or push, free fix first", async () => {
    renderPanel(report({ checks: [check("DMARC", "WARNING"), check("SPF", "PASS")], recommendations: [rec("Tune DMARC", "LOW")] }));
    expect(await screen.findByText("Your options for this finding")).toBeInTheDocument();
    // Wait for the saved-domain data so the "no Done for You link" assertions below are not vacuous.
    await screen.findByRole("link", { name: "Protect shop.example" });
    expect(screen.getByText(/warnings only, so there is no urgency/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Done for You" })).toBeNull();
    expect(screen.queryByText("Worth considering")).toBeNull();
    expect(screen.queryByRole("link", { name: "Or ask us to do it" })).toBeNull();
    expect(screen.getByText(/Prefer not to edit DNS yourself/)).toBeInTheDocument();
  });

  it("clean report: Protect only, optional, no Done for You", async () => {
    renderPanel(report({ checks: [check("SPF", "PASS"), check("DMARC", "PASS")], recommendations: [] }));
    expect(await screen.findByText("Keep this domain healthy")).toBeInTheDocument();
    expect(screen.getByText(/It is optional/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Done for You" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Open the Fix Wizard" })).toBeNull();
  });

  it("clean report with some unassessed checks does not count them as passed", async () => {
    renderPanel(report({ checks: [check("SPF", "PASS"), check("DNSSEC", "NOT_ASSESSED")], recommendations: [] }));
    expect(await screen.findByText(/1 check was not assessed, so they are not counted as passed/)).toBeInTheDocument();
  });

  it.each(["NOT_ASSESSED", "SKIPPED"])("all checks %s: never says nothing needs fixing and sells nothing", async (status) => {
    renderPanel(report({ checks: [check("SPF", status), check("DMARC", status)], recommendations: [] }));
    expect(await screen.findByText("We could not assess these checks")).toBeInTheDocument();
    expect(screen.getByText(/cannot confirm that your domain is healthy/)).toBeInTheDocument();
    expect(screen.queryByText(/Nothing needs fixing/)).toBeNull();
    expect(screen.queryByText("Keep this domain healthy")).toBeNull();
    expect(screen.queryByText("Protect")).toBeNull();
    expect(await screen.findByRole("link", { name: "Open this domain to scan again" })).toHaveAttribute("href", "/dashboard/domains/d1");
  });

  it("mixes failures with unassessed checks honestly", async () => {
    renderPanel(report({ checks: [check("SPF", "FAIL"), check("DKIM", "NOT_ASSESSED")], recommendations: [rec("Fix SPF", "LOW")] }));
    expect(await screen.findByText(/1 other check was not assessed and is not counted as passed/)).toBeInTheDocument();
  });

  it("renders nothing for a failed scan", () => {
    expect(renderPanel(report({ status: "FAILED" })).container).toBeEmptyDOMElement();
  });
});

describe("ReportPlanPanel: roles and domain readiness", () => {
  it("does not offer to buy for non-owners", async () => {
    mockRole.current = "MEMBER";
    renderPanel(report());
    expect(await screen.findAllByText(/Ask them to set this up/)).toHaveLength(2);
    expect(screen.queryByRole("link", { name: /Protect shop\.example/ })).toBeNull();
    expect(screen.queryByRole("link", { name: "Or ask us to do it" })).toBeNull();
  });

  it("asks to save and verify the domain before Done for You or Protect (no preselect link)", async () => {
    mockDomains.current = [];
    renderPanel(report());
    expect(await screen.findAllByText(/Save and verify this domain/)).toHaveLength(2);
    expect(screen.queryByRole("link", { name: /Order for/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Protect shop\.example/ })).toBeNull();
  });

  it("sends an unverified domain to verification before buying", async () => {
    mockDomains.current = [{ id: "d1", name: "shop.example", isVerified: false }];
    renderPanel(report());
    expect((await screen.findAllByRole("link", { name: "Verify ownership" })).length).toBe(2);
    expect(screen.queryByRole("link", { name: /Protect shop\.example/ })).toBeNull();
  });
});

describe("ReportPlanPanel: existing subscription and order", () => {
  beforeEach(() => {
    mockEnt.current = { data: { tier: "PROTECT", scheduledMonitoring: true, maxSavedDomains: 25, subscription: { status: "ACTIVE" } } };
  });

  it("existing Protect subscriber with this domain protected: confirmed by the monitoring data", async () => {
    renderPanel(report());
    expect(await screen.findByText(/shop\.example is protected and monitored/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Manage protected domains" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Protect shop\.example/ })).toBeNull();
  });

  it("existing Protect subscriber with this domain protected and an open order: hides pricing cards and shows compact status rows", async () => {
    mockOrders.current = [{ id: "o7", status: "PAID", domainId: "d1", domainName: "shop.example" }];
    renderPanel(report());
    expect(await screen.findByText(/shop\.example is protected and monitored/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Manage protected domains" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View your order" })).toHaveAttribute("href", "/dashboard/orders/o7");
    expect(screen.getByRole("link", { name: "Open the Fix Wizard" })).toHaveAttribute("href", "/dashboard/fix-wizard/s1");
    expect(screen.queryByText("£9")).toBeNull();
    expect(screen.queryByText("£149")).toBeNull();
    expect(screen.queryByText("Worth considering")).toBeNull();
  });

  it("existing subscriber, domain not monitored: does not claim protection", async () => {
    mockMonitoring.current = { enabled: false, active: false };
    renderPanel(report());
    expect(await screen.findByText(/not one of its protected domains/)).toBeInTheDocument();
    expect(screen.queryByText(/is protected and monitored/)).toBeNull();
  });

  it("existing subscriber, monitoring status unavailable: says so instead of guessing", async () => {
    mockMonitoring.current = "error";
    renderPanel(report());
    expect(await screen.findByText(/could not check whether this domain is protected/)).toBeInTheDocument();
  });

  it("shows a past-due subscription status instead of implying all is well", async () => {
    mockEnt.current = { data: { tier: "PROTECT", scheduledMonitoring: true, maxSavedDomains: 25, subscription: { status: "PAST_DUE" } } };
    renderPanel(report());
    expect(await screen.findByText(/Subscription status: Payment past due/)).toBeInTheDocument();
  });

  it("existing Done for You order for this domain: links to it and offers no second purchase", async () => {
    mockEnt.current = { data: { tier: "FREE", maxSavedDomains: 25, subscription: null } };
    mockOrders.current = [{ id: "o7", status: "IN_PROGRESS", domainId: "d1", domainName: "shop.example" }];
    renderPanel(report());
    expect(await screen.findByRole("link", { name: "View your order" })).toHaveAttribute("href", "/dashboard/orders/o7");
    expect(screen.getByText("In progress")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Order for/ })).toBeNull();
    expect(screen.queryByRole("link", { name: "Or ask us to do it" })).toBeNull();
  });

  it("a completed order does not block a new one", async () => {
    mockEnt.current = { data: { tier: "FREE", maxSavedDomains: 25, subscription: null } };
    mockOrders.current = [{ id: "o1", status: "COMPLETED", domainId: "d1", domainName: "shop.example" }];
    renderPanel(report());
    expect(await screen.findByRole("link", { name: "Order for shop.example" })).toBeInTheDocument();
  });
});

describe("ReportPlanPanel: loading and failure", () => {
  it("shows a loading state while entitlements load", () => {
    mockEnt.current = { isLoading: true, data: undefined };
    renderPanel(report());
    expect(screen.getByRole("status")).toHaveTextContent(/Loading your plan options/);
    expect(screen.queryByRole("link", { name: /Order for/ })).toBeNull();
  });

  it("when entitlements fail: warns, keeps free fixes, does not claim any plan is active, and can retry", async () => {
    mockEnt.current = { data: undefined, isError: true };
    renderPanel(report());
    expect(await screen.findByText("Plan status unavailable")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Open the Fix Wizard" }).length).toBeGreaterThan(0);
    expect(screen.queryByText(/is protected and monitored/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it("when pricing cannot be loaded: no invented prices and no purchase links", async () => {
    mockPricing.current = { loaded: false, isError: true, protectAvailable: true };
    renderPanel(report());
    expect(await screen.findAllByText("Price unavailable")).toHaveLength(2);
    expect(screen.getByText(/purchase links are hidden/)).toBeInTheDocument();
    expect(screen.queryByText("£149")).toBeNull();
    expect(screen.queryByRole("link", { name: /Order for/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Protect shop\.example/ })).toBeNull();
  });

  it("when the backend says Protect is not available yet, it offers no purchase link", async () => {
    mockPricing.current = { loaded: true, isError: false, protectAvailable: false };
    renderPanel(report());
    expect(await screen.findByText("Protect is not available yet.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Protect shop\.example/ })).toBeNull();
  });
});
