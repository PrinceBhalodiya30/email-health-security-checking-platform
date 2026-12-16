import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AdminBillingManagement } from "@/features/admin/components/admin-billing-management";

const mockApi = jest.fn();
jest.mock("@/lib/api/client", () => ({
  apiRequest: (path: string) => mockApi(path),
}));

const overview = {
  subscriptions: [
    { status: "ACTIVE", count: 2, protectedDomains: 5 },
    { status: "PAST_DUE", count: 1, protectedDomains: 1 },
  ],
  orders: [{ status: "PENDING", count: 3 }],
  payments: [{ status: "SUCCEEDED", currency: "GBP", count: 4, totalMinor: 14900 }],
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AdminBillingManagement />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockApi.mockReset();
  mockApi.mockImplementation((path: string) => {
    if (path.startsWith("/admin/billing/overview")) return Promise.resolve(overview);
    if (path.startsWith("/admin/billing/subscriptions")) {
      return Promise.resolve({
        total: 1,
        page: 1,
        limit: 20,
        items: [
          {
            id: "s1",
            status: "PAST_DUE",
            quantity: 2,
            unitAmountMinor: 900,
            currency: "GBP",
            currentPeriodEnd: null,
            cancelAtPeriodEnd: false,
            workspaceName: "Acme Shop",
            ownerEmail: "owner@acme.test",
          },
        ],
      });
    }
    return Promise.resolve({ total: 0, page: 1, limit: 20, items: [] });
  });
});

describe("AdminBillingManagement", () => {
  it("shows overview figures and subscription rows from the read-only admin API", async () => {
    renderPage();
    expect(await screen.findByText("Acme Shop")).toBeInTheDocument();
    expect(screen.getByText("owner@acme.test")).toBeInTheDocument();
    expect(screen.getByText("£18")).toBeInTheDocument(); // 2 x £9 monthly
    expect(await screen.findByText("5 protected domains")).toBeInTheDocument();
    expect(screen.getByText("£149")).toBeInTheDocument(); // collected
  });

  it("switches tabs, resets filters and requests the matching endpoint with a status filter", async () => {
    renderPage();
    await screen.findByText("Acme Shop");
    fireEvent.click(screen.getByRole("tab", { name: "Payments" }));
    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith(expect.stringContaining("/admin/billing/payments?page=1")),
    );
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "FAILED" } });
    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith(expect.stringContaining("status=FAILED")),
    );
    expect(await screen.findByText("No records match these filters.")).toBeInTheDocument();
  });

  it("shows an error instead of fake data when the API fails", async () => {
    mockApi.mockImplementation(() => Promise.reject(new Error("Forbidden")));
    renderPage();
    expect((await screen.findAllByText("Forbidden")).length).toBeGreaterThan(0);
  });
});
