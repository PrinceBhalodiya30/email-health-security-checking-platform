import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { ReportPlanPanel } from "@/features/reports/components/report-plan-panel";
import {
  checksNeedingAttention,
  domainOrderReadiness,
  topRecommendationTitles,
} from "@/features/reports/utils/plan-panel";
import type { PublicScanReportResponse } from "@/types/public-scan";

const mockRole = { current: "OWNER" };
const mockTier = { current: "FREE" as "FREE" | "PROTECT" | undefined };
const mockDomains = { current: [{ id: "d1", name: "shop.example", isVerified: true }] };

jest.mock("@/lib/api/client", () => ({
  apiRequest: () => Promise.resolve({ items: mockDomains.current, total: mockDomains.current.length }),
}));
jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useActiveWorkspace: () => ({ activeWorkspace: { id: "w1", name: "Acme" }, role: mockRole.current }),
}));
jest.mock("@/features/billing/use-billing", () => ({
  useEntitlements: () => ({ data: mockTier.current ? { tier: mockTier.current } : undefined }),
}));
jest.mock("@/features/billing/api/pricing.api", () => ({
  usePricing: () => ({
    pricing: {
      protect: { unitAmountMinor: 900, maxDomains: 25 },
      doneForYou: { amountMinor: 14900 },
    },
  }),
}));

const check = (checkType: string, status: string) =>
  ({ checkType, status }) as unknown as PublicScanReportResponse["checks"][number];
const rec = (title: string, severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL") =>
  ({ title, severity }) as unknown as PublicScanReportResponse["recommendations"][number];

function report(over: Partial<PublicScanReportResponse> = {}): PublicScanReportResponse {
  return {
    scanId: "s1",
    domain: "shop.example",
    status: "COMPLETE",
    checks: [check("SPF", "FAIL"), check("DMARC", "WARNING"), check("MX", "PASS"), check("BIMI", "FAIL")],
    recommendations: [rec("Add DMARC", "MEDIUM"), rec("Fix SPF", "CRITICAL")],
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
  mockTier.current = "FREE";
  mockDomains.current = [{ id: "d1", name: "shop.example", isVerified: true }];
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
});

describe("ReportPlanPanel", () => {
  it("shows all three plans with the approved prices for an owner on a report with findings", async () => {
    renderPanel(report());
    expect(await screen.findByRole("link", { name: "Order for shop.example" })).toHaveAttribute(
      "href",
      "/dashboard/orders/new?domainId=d1",
    );
    expect(screen.getByText("Your options for these 2 findings")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the Fix Wizard" })).toHaveAttribute(
      "href",
      "/dashboard/fix-wizard/s1",
    );
    expect(screen.getByText("£0")).toBeInTheDocument();
    expect(screen.getByText("£149")).toBeInTheDocument();
    expect(screen.getByText("£9")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Choose domains to protect" })).toHaveAttribute(
      "href",
      "/dashboard/protected-domains",
    );
    expect(screen.getByText(/Starts only after your payment is confirmed/)).toBeInTheDocument();
    expect(screen.getByText(/may be outside the agreed scope/)).toBeInTheDocument();
  });

  it("does not offer to buy for non-owners", async () => {
    mockRole.current = "MEMBER";
    renderPanel(report());
    expect(await screen.findAllByText(/Ask them to set this up/)).toHaveLength(2);
    expect(screen.queryByRole("link", { name: "Choose domains to protect" })).toBeNull();
  });

  it("does not claim monitoring for this domain, only that the workspace has Protect", async () => {
    mockTier.current = "PROTECT";
    renderPanel(report());
    expect(await screen.findByRole("link", { name: "Manage protected domains" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Choose domains to protect" })).toBeNull();
  });

  it("asks to save and verify the domain before Done for You", async () => {
    mockDomains.current = [];
    renderPanel(report());
    expect(await screen.findByText(/Save and verify this domain/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Order for/ })).toBeNull();
  });

  it("with no findings, only the Protect option is shown", async () => {
    renderPanel(report({ checks: [check("SPF", "PASS")] }));
    expect(await screen.findByText("Keep this domain healthy")).toBeInTheDocument();
    expect(screen.queryByText("Done for You")).toBeNull();
    expect(screen.queryByRole("link", { name: "Open the Fix Wizard" })).toBeNull();
  });

  it("renders nothing for a failed scan or while entitlements are unknown", () => {
    const failed = renderPanel(report({ status: "FAILED" }));
    expect(failed.container).toBeEmptyDOMElement();
    failed.unmount();
    mockTier.current = undefined;
    expect(renderPanel(report()).container).toBeEmptyDOMElement();
  });
});
