import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { FindingRowActions } from "@/features/reports/components/finding-row-actions";
import { RecommendedFixesSection } from "@/features/reports/components/report/recommended-fixes";
import { stepIdForCheck, wizardHref } from "@/features/reports/utils/wizard-link";
import type { PublicScanReportResponse } from "@/types/public-scan";

const mockRole = { current: "OWNER" };
const mockDomains = { current: [{ id: "d1", name: "shop.example", isVerified: true }] };
const mockOrders = { current: [] as Array<{ id: string; status: string; domainId: string | null; domainName: string | null }> };
const mockPricing = { current: { loaded: true, available: true } };

jest.mock("@/lib/api/client", () => ({
  apiRequest: () => Promise.resolve({ items: mockDomains.current, total: mockDomains.current.length }),
}));
jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useActiveWorkspace: () => ({ activeWorkspace: { id: "w1", name: "Acme" }, role: mockRole.current }),
}));
jest.mock("@/features/done-for-you/use-done-for-you", () => ({
  useOrders: () => ({ data: mockOrders.current }),
}));
jest.mock("@/features/billing/api/pricing.api", () => ({
  usePricing: () => ({
    loaded: mockPricing.current.loaded,
    isError: false,
    pricing: { protect: { unitAmountMinor: 900, maxDomains: 25, available: true }, doneForYou: { amountMinor: 14900, available: mockPricing.current.available } },
  }),
}));

const check = (checkType: string, status: string) => ({ checkType, status }) as never;
const rec = (affectedCheck: string, severity: string) =>
  ({ affectedCheck, severity, title: `Fix ${affectedCheck}`, reason: "r", suggestedAction: "a", limitationsOrPrerequisites: "" }) as never;

const report = {
  scanId: "s1",
  domain: "shop.example",
  status: "COMPLETE",
  checks: [check("SPF", "FAIL"), check("DNSSEC", "FAIL"), check("DMARC", "WARNING"), check("MX", "FAIL"), check("LOOKALIKE_DOMAINS", "WARNING")],
  recommendations: [rec("SPF", "CRITICAL"), rec("DNSSEC", "HIGH"), rec("DMARC", "CRITICAL"), rec("MX", "LOW"), rec("LOOKALIKE_DOMAINS", "HIGH")],
} as unknown as PublicScanReportResponse;

function renderRow(checkType: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <FindingRowActions report={report} checkType={checkType} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockRole.current = "OWNER";
  mockDomains.current = [{ id: "d1", name: "shop.example", isVerified: true }];
  mockOrders.current = [];
  mockPricing.current = { loaded: true, available: true };
});

describe("wizard deep links", () => {
  it("builds a step link and finds the step for a check", () => {
    expect(wizardHref("s 1", "MTA_STS")).toBe("/dashboard/fix-wizard/s%201?check=MTA_STS");
    expect(wizardHref("s1")).toBe("/dashboard/fix-wizard/s1");
    const steps = [{ id: "a", checkType: "SPF" }, { id: "b", checkType: "DMARC" }, { id: "c", checkType: null }, { id: "d" }];
    expect(stepIdForCheck(steps, "DMARC")).toBe("b");
    expect(stepIdForCheck(steps, "CAA")).toBeNull();
    expect(stepIdForCheck(steps, null)).toBeNull();
  });
});

describe("FindingRowActions", () => {
  it("serious failed finding: free step link first, Done for You offered", async () => {
    renderRow("SPF");
    expect(screen.getByRole("link", { name: "Fix this yourself, step by step" })).toHaveAttribute("href", "/dashboard/fix-wizard/s1?check=SPF");
    expect(await screen.findByRole("link", { name: /have us do it/i })).toHaveAttribute("href", "/dashboard/orders/new?domainId=d1");
  });

  it("qualifies the scope for a serious DNSSEC finding", async () => {
    renderRow("DNSSEC");
    expect(await screen.findByText(/registrar/)).toBeInTheDocument();
  });

  it("a serious warning (not a failure) gets the free link but no Done for You", async () => {
    renderRow("DMARC");
    await screen.findByRole("link", { name: "Fix this yourself, step by step" });
    expect(screen.queryByRole("link", { name: /have us do it/i })).toBeNull();
  });

  it("a failed but low-severity finding gets no Done for You", async () => {
    renderRow("MX");
    await screen.findByRole("link", { name: "Fix this yourself, step by step" });
    expect(screen.queryByRole("link", { name: /have us do it/i })).toBeNull();
  });

  it("a check the wizard does not cover gets no wizard link", () => {
    const { container } = renderRow("LOOKALIKE_DOMAINS");
    expect(screen.queryByRole("link", { name: /step by step/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /have us do it/i })).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("members and unverified domains never see a purchase link", async () => {
    mockRole.current = "MEMBER";
    renderRow("SPF");
    await screen.findByRole("link", { name: "Fix this yourself, step by step" });
    expect(screen.queryByRole("link", { name: /have us do it/i })).toBeNull();
  });

  it("does not offer a purchase when the domain is not verified or pricing is unavailable", async () => {
    mockDomains.current = [{ id: "d1", name: "shop.example", isVerified: false }];
    const first = renderRow("SPF");
    await screen.findByRole("link", { name: "Fix this yourself, step by step" });
    expect(screen.queryByRole("link", { name: /have us do it/i })).toBeNull();
    first.unmount();
    mockDomains.current = [{ id: "d1", name: "shop.example", isVerified: true }];
    mockPricing.current = { loaded: true, available: false };
    renderRow("SPF");
    await screen.findByRole("link", { name: "Fix this yourself, step by step" });
    expect(screen.queryByRole("link", { name: /have us do it/i })).toBeNull();
  });

  it("with an open order, links to it instead of offering a second purchase", async () => {
    mockOrders.current = [{ id: "o3", status: "IN_PROGRESS", domainId: "d1", domainName: "shop.example" }];
    renderRow("SPF");
    expect(await screen.findByRole("link", { name: /You have a Done for You order/ })).toHaveAttribute("href", "/dashboard/orders/o3");
    expect(screen.queryByRole("link", { name: /have us do it/i })).toBeNull();
  });
});

describe("RecommendedFixesSection row actions", () => {
  const props = {
    recommendations: [{ affectedCheck: "SPF", title: "Fix SPF", severity: "CRITICAL", reason: "r", suggestedAction: "a", limitationsOrPrerequisites: "" }],
    checks: [],
    dnsHostGuide: { provider: null, steps: "" },
    selectedProvider: "",
    detectedProvider: null,
    onProviderChange: jest.fn(),
    expandedFixes: new Set<string>(),
    onToggleFix: jest.fn(),
    onExpandAll: jest.fn(),
    recheckResults: {},
    recheckingCheck: null,
    recheckErrors: {},
    onRecheckCheck: jest.fn(),
  };
  it("renders the slot under each fix when given, and nothing when omitted (signed-out views)", () => {
    const withSlot = render(<RecommendedFixesSection {...props} rowActions={(t) => <a href="/x">slot for {t}</a>} />);
    expect(screen.getByText("slot for SPF")).toBeInTheDocument();
    withSlot.unmount();
    render(<RecommendedFixesSection {...props} />);
    expect(screen.queryByText(/slot for/)).toBeNull();
  });
});
