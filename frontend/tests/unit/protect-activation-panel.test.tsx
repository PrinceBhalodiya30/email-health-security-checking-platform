import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { WorkspaceEntitlements } from "@/features/billing/api/billing.api";
import { ProtectActivationPanel } from "@/features/billing/components/protect-activation-panel";
import { saveProtectSelection } from "@/features/billing/protect-selection";

const mockApi = jest.fn();
const mockServerIds = { current: [] as string[] };

jest.mock("@/lib/api/client", () => ({ apiRequest: (...a: unknown[]) => mockApi(...a) }));
jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useActiveWorkspace: () => ({ canManageWorkspace: true }),
}));
jest.mock("@/features/billing/use-billing", () => ({
  useSelectedDomains: (_w: string, enabled: boolean) => ({
    data: enabled ? { domainIds: mockServerIds.current } : undefined,
  }),
}));

const ent = (tier: "FREE" | "PROTECT") => ({ tier }) as unknown as WorkspaceEntitlements;

function renderPanel(tier: "FREE" | "PROTECT") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProtectActivationPanel workspaceId="w1" entitlements={ent(tier)} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.history.pushState({}, "", "/dashboard/billing");
  mockApi.mockReset();
  mockServerIds.current = [];
  mockApi.mockImplementation((path: string, opts?: { method?: string }) => {
    if (path.startsWith("/domains?")) {
      return Promise.resolve({
        items: [
          { id: "d1", name: "a.com", isVerified: true },
          { id: "d2", name: "b.com", isVerified: true },
        ],
        total: 2,
      });
    }
    if (path.endsWith("/monitoring") && !opts?.method) return Promise.resolve({ enabled: false });
    return Promise.resolve({});
  });
});

describe("ProtectActivationPanel", () => {
  it("shows nothing until the backend confirms Protect, even with a remembered choice", () => {
    saveProtectSelection("w1", ["d1"]);
    renderPanel("FREE");
    expect(screen.queryByText(/Switch on protection/)).toBeNull();
  });

  it("uses the server-remembered choice after a checkout return, then enables each domain", async () => {
    window.history.pushState({}, "", "/dashboard/billing?checkout=success");
    mockServerIds.current = ["d1", "d2"];
    renderPanel("PROTECT");
    const button = await screen.findByRole("button", { name: "Activate 2 domains" });
    fireEvent.click(button);
    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith("/domains/d1/monitoring/enable", { method: "POST" }),
    );
    expect(mockApi).toHaveBeenCalledWith("/domains/d2/monitoring/enable", { method: "POST" });
  });

  it("does not consult the server choice without a checkout return", () => {
    mockServerIds.current = ["d1"];
    renderPanel("PROTECT");
    expect(screen.queryByText(/Switch on protection/)).toBeNull();
  });
});
