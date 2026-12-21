import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  DmarcImportsList,
  DmarcSendersList,
} from "@/features/domains/detail/dmarc-panels";
import { ScoreHistoryChart } from "@/features/domains/detail/history-panels";
import {
  CheckoutReturnNotice,
} from "@/features/billing/components/workspace-billing";
import {
  WorkspaceProtectionPanel,
  describeProtectionChange,
} from "@/features/billing/components/workspace-protection-panel";
import type { WorkspaceEntitlements } from "@/features/billing/api/billing.api";
import { QUANTITY_REDUCTION_COPY } from "@/features/billing/billing-copy";
import { getSiteUrl } from "@/lib/site-url";

const mockApiRequest = jest.fn();
const mockChangeQty = jest.fn();
const mockPricingMax = { current: 25 };

jest.mock("@/lib/api/client", () => {
  const actual = jest.requireActual("@/lib/api/client");
  return { ...actual, apiRequest: (...a: unknown[]) => mockApiRequest(...a) };
});
jest.mock("@/features/billing/api/billing.api", () => ({
  changeProtectedQuantity: (...a: unknown[]) => mockChangeQty(...a),
}));
jest.mock("@/features/billing/api/pricing.api", () => ({
  usePricing: () => ({
    loaded: true,
    isError: false,
    refetch: jest.fn(),
    pricing: {
      currency: "GBP",
      protect: {
        unitAmountMinor: 900,
        interval: "month",
        maxDomains: mockPricingMax.current,
        available: true,
      },
      doneForYou: { amountMinor: 14900, available: true },
      mode: "test",
    },
  }),
}));
jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useActiveWorkspace: () => ({
    activeWorkspace: { id: "w1", name: "Acme" },
    role: "OWNER",
    canEdit: true,
  }),
}));
const entitlements: WorkspaceEntitlements = {
  workspaceId: "w1",
  tier: "PROTECT",
  maxSavedDomains: 25,
  manualScans: true,
  reportsAndHistory: true,
  scheduledMonitoring: true,
  continuousDmarc: true,
  lookalikeMonitoring: true,
  automatedAlerts: true,
  protectedDomainQuantity: 1,
  subscription: null,
};
jest.mock("@/features/billing/use-billing", () => ({
  useProtectIntent: () => ({ data: undefined }),
  useConfirmProtectIntent: () => ({ isPending: false, isError: false, mutate: jest.fn() }),
  useRetryProtectIntent: () => ({ isPending: false, isError: false, mutate: jest.fn() }),
  useCancelProtectIntent: () => ({ isPending: false, isError: false, mutate: jest.fn() }),
  useEntitlements: () => ({
    isLoading: false,
    isError: false,
    data: mockEntitlements.current,
  }),
}));
const mockEntitlements = { current: entitlements };

function wrap(ui: ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("describeProtectionChange max from pricing", () => {
  const base = {
    kind: "add" as const,
    tier: "PROTECT" as const,
    quantity: 10,
    protectedCount: 10,
    isOwner: true,
  };
  it("uses the supplied backend limit in the blocked message", () => {
    expect(describeProtectionChange({ ...base, maxQuantity: 10 }).blocked).toBe(
      "A workspace can protect at most 10 domains.",
    );
    expect(describeProtectionChange({ ...base, maxQuantity: 50 }).blocked).toBeNull();
  });
  it("does not block locally when the limit is unknown (NaN)", () => {
    const r = describeProtectionChange({ ...base, quantity: 25, protectedCount: 25, maxQuantity: Number.NaN });
    expect(r.blocked).toBeNull();
    expect(r.needsQuantityIncrease).toBe(true);
  });
});

describe("WorkspaceProtectionPanel partial failure", () => {
  beforeEach(() => {
    mockApiRequest.mockReset();
    mockChangeQty.mockReset();
    mockPricingMax.current = 25;
    mockEntitlements.current = { ...entitlements, protectedDomainQuantity: 1 };
  });

  it("explains that the quantity was raised but enabling failed, and retry only calls enable", async () => {
    // d1 already protected (uses the single slot); d2 needs a quantity increase.
    mockApiRequest.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === "/domains/d1/monitoring") return { enabled: true, active: true };
      if (path === "/domains/d2/monitoring" && !opts?.method)
        return { enabled: false, active: false };
      if (path === "/domains/d2/monitoring/enable") {
        if (mockApiRequest.mock.calls.filter((c) => c[0] === path).length === 1)
          throw new Error("Monitoring service unavailable.");
        return {};
      }
      return {};
    });
    mockChangeQty.mockResolvedValue({ quantityChange: { status: "APPLIED" } });

    wrap(
      <WorkspaceProtectionPanel
        savedTotal={2}
        domains={[
          { id: "d1", name: "one.com", isVerified: true },
          { id: "d2", name: "two.com", isVerified: true },
        ]}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Select for Protect" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm and protect" }));

    expect(
      await screen.findByText(/Quantity was increased to 2 but two\.com was not enabled/),
    ).toBeInTheDocument();
    expect(mockChangeQty).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Retry enabling two\.com/ }));
    await waitFor(() =>
      expect(screen.getByText("two.com is now protected.")).toBeInTheDocument(),
    );
    expect(mockChangeQty).toHaveBeenCalledTimes(1); // retry did not touch the quantity
    expect(
      mockApiRequest.mock.calls.filter((c) => c[0] === "/domains/d2/monitoring/enable"),
    ).toHaveLength(2);
  });

  it("blocks with the pricing max when all slots are used", async () => {
    mockPricingMax.current = 1;
    mockApiRequest.mockImplementation(async (path: string) =>
      path === "/domains/d1/monitoring"
        ? { enabled: true, active: true }
        : { enabled: false, active: false },
    );
    wrap(
      <WorkspaceProtectionPanel
        savedTotal={2}
        domains={[
          { id: "d1", name: "one.com", isVerified: true },
          { id: "d2", name: "two.com", isVerified: true },
        ]}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Select for Protect" }));
    expect(
      await screen.findByText("A workspace can protect at most 1 domains."),
    ).toBeInTheDocument();
  });
});

describe("DMARC lists error state", () => {
  it("renders an error with retry instead of the empty state for senders", () => {
    const onRetry = jest.fn();
    render(
      <DmarcSendersList
        isLoading={false}
        isError
        onRetry={onRetry}
        senders={[]}
        canEdit
        isPending={false}
        onDecision={jest.fn()}
      />,
    );
    expect(screen.getByText("Could not load senders")).toBeInTheDocument();
    expect(screen.queryByText(/haven’t identified any senders yet/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalled();
  });
  it("renders an error instead of the empty state for imports", () => {
    render(<DmarcImportsList isLoading={false} isError imports={[]} />);
    expect(screen.getByText("Could not load imported reports")).toBeInTheDocument();
    expect(screen.queryByText(/No daily summaries have arrived yet/)).toBeNull();
  });
});

describe("ScoreHistoryChart", () => {
  const item = (id: string, createdAt: string, score: number) => ({
    id,
    score,
    deliveryScore: score,
    securityScore: score,
    grade: "B",
    state: "OK",
    changes: null,
    createdAt,
  });
  it("labels the plotted date range and does not need pagination", () => {
    render(
      <ScoreHistoryChart
        history={[
          item("b", "2026-03-10T00:00:00Z", 80),
          item("a", "2026-01-02T00:00:00Z", 60),
        ]}
      />,
    );
    expect(screen.getByTestId("score-chart-range")).toHaveTextContent(
      /Showing the 2 most recent stored scans/,
    );
  });
  it("shows an error with retry when the chart query fails", () => {
    const onRetry = jest.fn();
    render(<ScoreHistoryChart history={[]} isError onRetry={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalled();
  });
});

describe("misc audit fixes", () => {
  it("checkout canceled wording differs when a subscription already exists", () => {
    const withSub = {
      ...entitlements,
      subscription: {
        id: "s",
        status: "ACTIVE" as const,
        quantity: 1,
        currentPeriodEnd: "2027-01-01T00:00:00Z",
        cancelAtPeriodEnd: false,
        inGracePeriod: false,
        accessEndsAt: null,
        reason: "ACTIVE" as const,
      },
    };
    const { rerender } = render(
      <CheckoutReturnNotice state="canceled" e={withSub} pollExpired={false} />,
    );
    expect(screen.getByText(/existing subscription is unchanged/)).toBeInTheDocument();
    rerender(
      <CheckoutReturnNotice state="canceled" e={{ ...entitlements, subscription: null }} pollExpired={false} />,
    );
    expect(screen.getByText(/start Protect again/)).toBeInTheDocument();
  });

  it("shares one quantity-reduction statement", () => {
    expect(QUANTITY_REDUCTION_COPY).toMatch(/immediately/);
    expect(QUANTITY_REDUCTION_COPY).toMatch(/no credit/);
  });

  it("getSiteUrl falls back to localhost outside production and throws in production", () => {
    const env = process.env as Record<string, string | undefined>;
    const prevEnv = env.NODE_ENV;
    const prevUrl = env.NEXT_PUBLIC_APP_URL;
    delete env.NEXT_PUBLIC_APP_URL;
    try {
      expect(getSiteUrl()).toBe("http://localhost:3001");
      env.NODE_ENV = "production";
      expect(() => getSiteUrl()).toThrow(/NEXT_PUBLIC_APP_URL/);
      env.NEXT_PUBLIC_APP_URL = "https://x.test/";
      expect(getSiteUrl()).toBe("https://x.test");
    } finally {
      env.NODE_ENV = prevEnv;
      if (prevUrl === undefined) delete env.NEXT_PUBLIC_APP_URL;
      else env.NEXT_PUBLIC_APP_URL = prevUrl;
    }
  });
});
