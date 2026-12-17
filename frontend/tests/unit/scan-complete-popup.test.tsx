import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  PublicScanCompletePopup,
  ReopenNextStepsButton,
  ScanCompletePopup,
} from "@/features/reports/components/scan-complete-popup";
import { useScanPopupVisibility } from "@/features/reports/use-scan-popup-visibility";
import { derivePopupModel } from "@/features/reports/utils/scan-popup";
import type { PublicScanReportResponse } from "@/types/public-scan";

const mockRole = { current: "OWNER" };
const mockDomains = { current: [{ id: "d1", name: "shop.example", isVerified: true }] as Array<{ id: string; name: string; isVerified: boolean }> };
const mockOrders = { current: [] as Array<{ id: string; status: string; domainId: string | null; domainName: string | null }> };
const mockTier = { current: "FREE" as string };
const mockMonitoring = { current: { enabled: false, active: false } };

jest.mock("@/lib/api/client", () => ({
  apiRequest: (path: string) =>
    path.includes("/monitoring")
      ? Promise.resolve(mockMonitoring.current)
      : Promise.resolve({ items: mockDomains.current, total: mockDomains.current.length }),
}));
jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useActiveWorkspace: () => ({ activeWorkspace: { id: "w1", name: "Acme" }, role: mockRole.current }),
}));
jest.mock("@/features/done-for-you/use-done-for-you", () => ({
  useOrders: () => ({ data: mockOrders.current }),
}));
jest.mock("@/features/billing/use-billing", () => ({
  useEntitlements: () => ({
    isLoading: false,
    data: { tier: mockTier.current, scheduledMonitoring: mockTier.current === "PROTECT", subscription: null },
    refetch: jest.fn(),
  }),
}));
jest.mock("@/features/billing/api/pricing.api", () => ({
  usePricing: () => ({
    loaded: true,
    isError: false,
    pricing: { protect: { unitAmountMinor: 900, maxDomains: 25, available: true }, doneForYou: { amountMinor: 14900, available: true } },
  }),
}));

const check = (checkType: string, status: string) => ({ checkType, status }) as never;
const rec = (affectedCheck: string, severity: string) =>
  ({ affectedCheck, severity, title: `Fix ${affectedCheck}`, reason: "r", suggestedAction: "a", limitationsOrPrerequisites: "" }) as never;

function makeReport(checks: unknown[], recs: unknown[] = [], status = "COMPLETE") {
  return { scanId: "s1", domain: "shop.example", status, checks, recommendations: recs } as unknown as PublicScanReportResponse;
}

const multiCritical = makeReport(
  [check("SPF", "FAIL"), check("DMARC", "FAIL"), check("DKIM", "WARNING"), check("MX", "PASS")],
  [rec("SPF", "CRITICAL"), rec("DMARC", "HIGH")],
);
const oneCritical = makeReport([check("SPF", "FAIL"), check("MX", "PASS")], [rec("SPF", "CRITICAL")]);
const warningsOnly = makeReport([check("DKIM", "WARNING"), check("MX", "PASS")], [rec("DKIM", "LOW")]);
const healthy = makeReport([check("SPF", "PASS"), check("DMARC", "PASS")]);
const allNotAssessed = makeReport([check("SPF", "NOT_ASSESSED"), check("DMARC", "NOT_ASSESSED")]);
const skipped = makeReport([check("SPF", "SKIPPED"), check("DKIM", "SKIPPED")]);
const failedScan = makeReport([], [], "FAILED");

function Harness({ report, signedOut = false, onSave = jest.fn() }: Readonly<{ report: PublicScanReportResponse; signedOut?: boolean; onSave?: () => void }>) {
  const controls = useScanPopupVisibility(report.scanId, true);
  return (
    <>
      <ReopenNextStepsButton controls={controls} />
      {signedOut ? (
        <PublicScanCompletePopup report={report} controls={controls} onSave={onSave} />
      ) : (
        <ScanCompletePopup report={report} controls={controls} />
      )}
    </>
  );
}

function renderPopup(report: PublicScanReportResponse, opts: { signedOut?: boolean; onSave?: () => void } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (r: PublicScanReportResponse) => (
    <QueryClientProvider client={qc}>
      <Harness report={r} {...opts} />
    </QueryClientProvider>
  );
  const view = render(ui(report));
  return { ...view, rerenderReport: (r: PublicScanReportResponse) => view.rerender(ui(r)) };
}

beforeEach(() => {
  window.sessionStorage.clear();
  mockRole.current = "OWNER";
  mockDomains.current = [{ id: "d1", name: "shop.example", isVerified: true }];
  mockOrders.current = [];
  mockTier.current = "FREE";
  mockMonitoring.current = { enabled: false, active: false };
});

const popup = async () => {
  const el = await screen.findByTestId("scan-complete-popup");
  await waitFor(() => expect(el).not.toHaveAttribute("aria-busy"));
  return el;
};

describe("derivePopupModel", () => {
  it("derives each state from real check statuses", () => {
    expect(derivePopupModel(multiCritical)).toMatchObject({ kind: "attention", failed: 2, warnings: 1, severity: "multiple" });
    expect(derivePopupModel(oneCritical)).toMatchObject({ kind: "attention", failed: 1, severity: "serious" });
    expect(derivePopupModel(warningsOnly)).toMatchObject({ kind: "warnings", warnings: 1, failed: 0 });
    expect(derivePopupModel(healthy).kind).toBe("healthy");
    expect(derivePopupModel(allNotAssessed)).toMatchObject({ kind: "unassessed", unassessed: 2 });
    expect(derivePopupModel(skipped).kind).toBe("unassessed");
    expect(derivePopupModel(failedScan).kind).toBe("error");
  });

  it("never says secure when checks were not assessed", () => {
    const m = derivePopupModel(allNotAssessed);
    expect(`${m.heading} ${m.description}`).not.toMatch(/is secure|looks healthy|everything|nothing needs/i);
    const mixed = derivePopupModel(makeReport([check("SPF", "PASS"), check("DNSSEC", "NOT_ASSESSED")]));
    expect(mixed.description).toMatch(/not assessed.*not counted as passed/);
  });
});

describe("signed-in popup states", () => {
  it("multiple critical failures: real counts, Free primary, Done for You and Protect with prices", async () => {
    renderPopup(multiCritical);
    const p = await popup();
    expect(p).toHaveAttribute("data-popup-kind", "attention");
    expect(screen.getByText("Your domain needs attention")).toBeInTheDocument();
    expect(p).toHaveTextContent("2 checks failed and 1 warning");
    expect(screen.getByTestId("popup-action-free")).toHaveAttribute("href", "/dashboard/fix-wizard/s1");
    expect(screen.getByTestId("popup-secondary-dfy")).toHaveTextContent("£149");
    expect(screen.getByTestId("popup-secondary-dfy").querySelector("a")).toHaveAttribute("href", "/dashboard/orders/new?domainId=d1");
    expect(screen.getByTestId("popup-secondary-protect").querySelector("a")).toHaveAttribute("href", "/dashboard/protected-domains?domainId=d1");
    expect(screen.getByTestId("popup-secondary-protect")).toHaveTextContent("£9");
  });

  it("one critical failure uses singular copy", async () => {
    renderPopup(oneCritical);
    expect(await popup()).toHaveTextContent("1 check failed.");
  });

  it("warnings only: free first, Done for You only as a quiet option", async () => {
    renderPopup(warningsOnly);
    const p = await popup();
    expect(screen.getByText("A few things could be improved")).toBeInTheDocument();
    expect(p).toHaveTextContent("1 warning found");
    expect(screen.getByTestId("popup-action-free")).toBeInTheDocument();
    expect(screen.getByTestId("popup-secondary-dfy")).toBeInTheDocument();
  });

  it("warnings only for a member: no Done for You, owner guidance for Protect", async () => {
    mockRole.current = "MEMBER";
    renderPopup(warningsOnly);
    await popup();
    expect(screen.queryByTestId("popup-secondary-dfy")).not.toBeInTheDocument();
    expect(screen.getByText(/workspace owner/i)).toBeInTheDocument();
  });

  it("healthy: Protect only, no fix CTA or Done for You, states it reflects the current scan", async () => {
    renderPopup(healthy);
    const p = await popup();
    expect(screen.getByText("Your domain looks healthy!")).toBeInTheDocument();
    expect(p).toHaveTextContent("current scan");
    expect(screen.getByTestId("popup-action-protect")).toHaveAttribute("href", "/dashboard/protected-domains?domainId=d1");
    expect(screen.queryByTestId("popup-action-free")).not.toBeInTheDocument();
    expect(screen.queryByTestId("popup-secondary-dfy")).not.toBeInTheDocument();
  });

  it.each([
    ["NOT_ASSESSED", allNotAssessed],
    ["SKIPPED", skipped],
  ])("all %s: limitation message and re-scan, no purchase options", async (_n, report) => {
    renderPopup(report);
    await popup();
    expect(screen.getByText("Some security checks could not be completed")).toBeInTheDocument();
    expect(screen.getByTestId("popup-action-rescan")).toHaveAttribute("href", "/dashboard/domains/d1");
    expect(screen.queryByTestId("popup-secondary-dfy")).not.toBeInTheDocument();
    expect(screen.queryByTestId("popup-secondary-protect")).not.toBeInTheDocument();
    expect(screen.queryByText(/everything is secure|nothing needs fixing/i)).not.toBeInTheDocument();
  });

  it("scan error: retry only, no purchase recommendations", async () => {
    renderPopup(failedScan);
    await popup();
    expect(screen.getByText("We couldn't complete this scan")).toBeInTheDocument();
    expect(screen.getByTestId("popup-action-rescan")).toHaveTextContent("Try again");
    expect(screen.queryByTestId("popup-secondary-dfy")).not.toBeInTheDocument();
    expect(screen.queryByTestId("popup-secondary-protect")).not.toBeInTheDocument();
  });
});

describe("entitlements, roles and domain context", () => {
  it("Protect subscriber with a protected domain sees status, not a purchase", async () => {
    mockTier.current = "PROTECT";
    mockMonitoring.current = { enabled: true, active: true };
    renderPopup(multiCritical);
    await popup();
    await waitFor(() => expect(screen.getByTestId("popup-secondary-protect")).toHaveTextContent("shop.example is protected and monitored"));
    expect(screen.getByTestId("popup-secondary-protect").querySelector("a")).toBeNull();
    expect(screen.getByTestId("popup-secondary-protect")).not.toHaveTextContent("£9");
  });

  it("Protect subscriber with an unprotected domain is offered to add it, not to subscribe again", async () => {
    mockTier.current = "PROTECT";
    renderPopup(healthy);
    await popup();
    await waitFor(() => expect(screen.getByTestId("popup-action-protect")).toHaveTextContent("Add this domain to Protect"));
  });

  it("existing open Done for You order links to the order instead of a new purchase", async () => {
    mockOrders.current = [{ id: "o9", status: "IN_PROGRESS", domainId: "d1", domainName: "shop.example" }];
    renderPopup(multiCritical);
    await popup();
    expect(screen.getByTestId("popup-secondary-dfy").querySelector("a")).toHaveAttribute("href", "/dashboard/orders/o9");
    expect(screen.queryByText(/orders\/new/)).not.toBeInTheDocument();
  });

  it("MEMBER gets owner guidance and no purchase links", async () => {
    mockRole.current = "MEMBER";
    renderPopup(multiCritical);
    const p = await popup();
    expect(p).toHaveTextContent("Billing is handled by the workspace owner");
    expect(screen.getByTestId("popup-action-free")).toBeInTheDocument();
    expect(p.querySelector('a[href*="orders/new"]')).toBeNull();
    expect(p.querySelector('a[href*="protected-domains"]')).toBeNull();
  });

  it("unverified domain routes to verification instead of ordering", async () => {
    mockDomains.current = [{ id: "d1", name: "shop.example", isVerified: false }];
    renderPopup(multiCritical);
    const p = await popup();
    expect(p.querySelector('a[href*="orders/new"]')).toBeNull();
    expect(screen.getByTestId("popup-secondary-dfy").querySelector("a")).toHaveAttribute("href", "/dashboard/domains/d1");
  });

  it("domain not saved routes to Domains", async () => {
    mockDomains.current = [];
    renderPopup(multiCritical);
    await popup();
    expect(screen.getByTestId("popup-secondary-protect").querySelector("a")).toHaveAttribute("href", "/dashboard/domains");
  });
});

describe("signed-out public report", () => {
  it("routes the primary action through save/claim and shows plan prices as text", async () => {
    const onSave = jest.fn();
    renderPopup(multiCritical, { signedOut: true, onSave });
    const p = await popup();
    expect(p).toHaveTextContent("£149");
    expect(p).toHaveTextContent("£9");
    expect(p.querySelector("a[href*='orders']")).toBeNull();
    fireEvent.click(screen.getByTestId("popup-action-save"));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("scan error links to a new scan", async () => {
    renderPopup(failedScan, { signedOut: true });
    await popup();
    expect(screen.getByTestId("popup-action-rescan")).toHaveAttribute("href", "/");
  });

  it("healthy shows Protect as optional", async () => {
    renderPopup(healthy, { signedOut: true });
    const p = await popup();
    expect(p).toHaveTextContent("optional");
    expect(screen.queryByText(/Done for You/)).not.toBeInTheDocument();
  });
});

describe("accessibility, dismissal and re-render behaviour", () => {
  it("is a labelled, non-modal dialog with a dismiss button", async () => {
    renderPopup(warningsOnly);
    const p = await popup();
    expect(p).toHaveAttribute("role", "dialog");
    expect(p).toHaveAttribute("aria-modal", "false");
    expect(p).toHaveAccessibleName("A few things could be improved");
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
  });

  it("dismisses with the close button and Escape, stays dismissed on re-render, and can be reopened", async () => {
    jest.useFakeTimers();
    try {
      const { rerenderReport } = renderPopup(warningsOnly);
      await act(async () => {
        jest.advanceTimersByTime(50);
      });
      expect(screen.getByTestId("scan-complete-popup")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      act(() => {
        jest.advanceTimersByTime(400);
      });
      expect(screen.queryByTestId("scan-complete-popup")).not.toBeInTheDocument();
      rerenderReport({ ...warningsOnly });
      act(() => {
        jest.advanceTimersByTime(400);
      });
      expect(screen.queryByTestId("scan-complete-popup")).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId("reopen-next-steps"));
      act(() => {
        jest.advanceTimersByTime(50);
      });
      expect(screen.getByTestId("scan-complete-popup")).toBeInTheDocument();
      fireEvent.keyDown(document, { key: "Escape" });
      act(() => {
        jest.advanceTimersByTime(400);
      });
      expect(screen.queryByTestId("scan-complete-popup")).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not appear again for the same scan after a remount (redirect or revisit)", async () => {
    const first = renderPopup(warningsOnly);
    await popup();
    first.unmount();
    renderPopup(warningsOnly);
    await waitFor(() => expect(screen.getByTestId("reopen-next-steps")).toBeInTheDocument());
    expect(screen.queryByTestId("scan-complete-popup")).not.toBeInTheDocument();
  });

  it("is not shown until a report is ready", () => {
    function NotReady() {
      const controls = useScanPopupVisibility("s-pending", false);
      return <span data-testid="state">{String(controls.open)}</span>;
    }
    render(<NotReady />);
    expect(screen.getByTestId("state")).toHaveTextContent("false");
    expect(window.sessionStorage.getItem("sendora:scan-popup:s-pending")).toBeNull();
  });
});
