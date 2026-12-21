import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import type { ProtectIntent } from "@/features/billing/api/billing.api";
import { ProtectIntentBanner } from "@/features/billing/components/protect-intent-banner";
import { WorkspaceProtectionPanel } from "@/features/billing/components/workspace-protection-panel";

const mockApiRequest = jest.fn();
const mockChangeQty = jest.fn();
const mockFetchIntent = jest.fn();
const mockConfirm = jest.fn();
const mockRetry = jest.fn();

jest.mock("@/lib/api/client", () => {
  const actual = jest.requireActual("@/lib/api/client");
  return { ...actual, apiRequest: (...a: unknown[]) => mockApiRequest(...a) };
});
jest.mock("@/features/billing/api/billing.api", () => ({
  changeProtectedQuantity: (...a: unknown[]) => mockChangeQty(...a),
  fetchProtectIntent: (...a: unknown[]) => mockFetchIntent(...a),
  confirmProtectIntent: (...a: unknown[]) => mockConfirm(...a),
  retryProtectIntent: (...a: unknown[]) => mockRetry(...a),
  fetchEntitlements: () =>
    Promise.resolve({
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
    }),
}));
jest.mock("@/features/billing/api/pricing.api", () => ({
  usePricing: () => ({
    loaded: true,
    isError: false,
    pricing: { protect: { maxDomains: 25 } },
  }),
}));
jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useActiveWorkspace: () => ({
    activeWorkspace: { id: "w1", name: "Acme" },
    role: "OWNER",
    canEdit: true,
    canManageWorkspace: true,
  }),
}));

const INTENT_ID = "0b6d8e0a-3c1f-4a52-9d7e-5a1c2b3d4e5f";
const base: ProtectIntent = {
  id: INTENT_ID,
  status: "AWAITING_PAYMENT",
  domainId: "d2",
  domainName: "two.com",
  baseQuantity: 1,
  targetQuantity: 2,
  paid: false,
  failureCode: null,
  retryable: false,
  expiresAt: "2030-01-01T00:00:00.000Z",
  activatedAt: null,
};

function wrap(ui: ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

function setUrl(search: string) {
  window.history.replaceState({}, "", `/dashboard/billing${search}`);
}

beforeEach(() => {
  [mockApiRequest, mockChangeQty, mockFetchIntent, mockConfirm, mockRetry].forEach(
    (m) => m.mockReset(),
  );
  setUrl("");
});

describe("Select for Protect needing an extra paid slot", () => {
  it("sends the chosen domain with the quantity request and does not enable anything before payment", async () => {
    const assign = jest.fn();
    const original = window.location;
    // jsdom cannot navigate: replace location with a stub that records the redirect.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (window as any).location;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).location = { ...original, assign, search: "" };
    try {
      mockApiRequest.mockImplementation(async (path: string) => {
        if (path === "/domains/d1/monitoring") return { enabled: true, active: true };
        if (path === "/domains/d2/monitoring") return { enabled: false, active: false };
        return {};
      });
      mockFetchIntent.mockResolvedValue({ intent: null });
      mockChangeQty.mockResolvedValue({
        quantityChange: {
          status: "REQUIRES_PAYMENT",
          requestedQuantity: 2,
          paymentUrl: "https://billing.stripe.com/p/session/x",
          intentId: INTENT_ID,
        },
      });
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

      await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
      expect(mockChangeQty).toHaveBeenCalledWith("w1", 2, "d2");
      expect(
        mockApiRequest.mock.calls.filter((c) => String(c[0]).endsWith("/monitoring/enable")),
      ).toHaveLength(0);
      expect(
        await screen.findByText(/protection for two\.com starts automatically once Stripe confirms/),
      ).toBeInTheDocument();
    } finally {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).location = original;
    }
  });
});

describe("ProtectIntentBanner", () => {
  it("shows nothing when there is no request", async () => {
    mockFetchIntent.mockResolvedValue({ intent: null });
    const { container } = wrap(
      <ProtectIntentBanner workspaceId="w1" enabled isOwner />,
    );
    await waitFor(() => expect(mockFetchIntent).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("does not fetch for roles that cannot view billing", () => {
    wrap(<ProtectIntentBanner workspaceId="w1" enabled={false} isOwner={false} />);
    expect(mockFetchIntent).not.toHaveBeenCalled();
  });

  it("says nothing is switched on until Stripe confirms while the payment is pending", async () => {
    mockFetchIntent.mockResolvedValue({ intent: base });
    wrap(<ProtectIntentBanner workspaceId="w1" enabled isOwner />);
    expect(await screen.findByText("Waiting for payment")).toBeInTheDocument();
    expect(
      screen.getByText(/Nothing is switched on until Stripe confirms/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/is now protected/)).toBeNull();
  });

  it("reports payment received and activation in progress once the backend says paid", async () => {
    mockFetchIntent.mockResolvedValue({
      intent: { ...base, status: "ACTIVATING", paid: true },
    });
    wrap(<ProtectIntentBanner workspaceId="w1" enabled isOwner />);
    expect(await screen.findByText("Payment received")).toBeInTheDocument();
    expect(screen.getByText(/Switching on protection for two\.com/)).toBeInTheDocument();
  });

  it("reports success when activated", async () => {
    mockFetchIntent.mockResolvedValue({
      intent: { ...base, status: "ACTIVATED", paid: true },
    });
    wrap(<ProtectIntentBanner workspaceId="w1" enabled isOwner />);
    expect(await screen.findByText("two.com is now protected.")).toBeInTheDocument();
  });

  it("on a failed activation explains it, says there is no second charge, and retry only calls retry", async () => {
    mockFetchIntent.mockResolvedValue({
      intent: {
        ...base,
        status: "ACTIVATION_FAILED",
        paid: true,
        failureCode: "NO_PROTECTED_CAPACITY",
      },
    });
    const activated = { ...base, status: "ACTIVATED" as const, paid: true };
    mockRetry.mockImplementation(async () => {
      mockFetchIntent.mockResolvedValue({ intent: activated }); // the server state after retry
      return { intent: activated };
    });
    wrap(<ProtectIntentBanner workspaceId="w1" enabled isOwner />);
    expect(
      await screen.findByText(/Payment succeeded, but two\.com is not protected yet/),
    ).toBeInTheDocument();
    expect(screen.getByText(/All protected-domain slots are in use/)).toBeInTheDocument();
    expect(screen.getByText(/will not charge you again/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Retry switching on two\.com/ }));
    expect(await screen.findByText("two.com is now protected.")).toBeInTheDocument();
    expect(mockRetry).toHaveBeenCalledWith("w1", INTENT_ID);
    expect(mockChangeQty).not.toHaveBeenCalled();
  });

  it("does not offer retry to a non-owner", async () => {
    mockFetchIntent.mockResolvedValue({
      intent: { ...base, status: "ACTIVATION_FAILED", paid: true, failureCode: "ACTIVATION_ERROR" },
    });
    wrap(<ProtectIntentBanner workspaceId="w1" enabled isOwner={false} />);
    await screen.findByText(/not protected yet/);
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  });

  it("asks the backend to confirm exactly once when returning from payment, using only the opaque id", async () => {
    setUrl(`?quantity=updated&intent=${INTENT_ID}`);
    mockFetchIntent.mockResolvedValue({ intent: base });
    const activated = { ...base, status: "ACTIVATED" as const, paid: true };
    mockConfirm.mockImplementation(async () => {
      mockFetchIntent.mockResolvedValue({ intent: activated }); // the server state after confirm
      return { intent: activated };
    });
    const { rerender } = wrap(
      <ProtectIntentBanner workspaceId="w1" enabled isOwner />,
    );
    await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(1));
    expect(mockConfirm).toHaveBeenCalledWith("w1", INTENT_ID);
    expect(await screen.findByText("two.com is now protected.")).toBeInTheDocument();
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ProtectIntentBanner workspaceId="w1" enabled isOwner />
      </QueryClientProvider>,
    );
    expect(mockConfirm).toHaveBeenCalledTimes(1);
  });

  it("ignores a malformed intent id in the URL and never confirms for a non-owner", async () => {
    setUrl("?quantity=updated&intent=not-a-uuid");
    mockFetchIntent.mockResolvedValue({ intent: null });
    wrap(<ProtectIntentBanner workspaceId="w1" enabled isOwner />);
    await waitFor(() => expect(mockFetchIntent).toHaveBeenCalled());
    expect(mockConfirm).not.toHaveBeenCalled();

    setUrl(`?quantity=updated&intent=${INTENT_ID}`);
    mockFetchIntent.mockResolvedValue({ intent: base });
    wrap(<ProtectIntentBanner workspaceId="w1" enabled isOwner={false} />);
    await screen.findByText("Waiting for payment");
    expect(mockConfirm).not.toHaveBeenCalled();
  });
});
