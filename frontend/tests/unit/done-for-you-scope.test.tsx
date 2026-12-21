import { render, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NewOrderFlow } from "@/features/done-for-you/components/new-order-flow";
import { DoneForYouInfo } from "@/features/done-for-you/components/done-for-you-info";

jest.mock("@/features/billing/api/pricing.api", () => ({
  usePricing: () => ({
    loaded: true,
    isError: false,
    pricing: {
      currency: "GBP",
      protect: { unitAmountMinor: 900, interval: "month", maxDomains: 25, available: true },
      doneForYou: { amountMinor: 14900, available: true },
      mode: "live",
    },
  }),
}));
jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useActiveWorkspace: () => ({ activeWorkspace: { id: "w1", name: "W", role: "OWNER" } }),
}));
jest.mock("@/lib/api/client", () => ({
  apiRequest: jest.fn().mockResolvedValue({
    items: [{ id: "d1", name: "shop.example", isVerified: true }],
  }),
}));
const mutate = jest.fn();
jest.mock("@/features/done-for-you/use-done-for-you", () => ({
  useCreateOrder: () => ({ mutate, isPending: false }),
}));

function renderFlow() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <NewOrderFlow />
    </QueryClientProvider>,
  );
}

describe("Done for You order authorisation", () => {
  beforeEach(() => mutate.mockClear());

  it("requires both the price confirmation and the DNS authorisation before payment", async () => {
    renderFlow();
    fireEvent.change(await screen.findByLabelText(/choose a domain/i), {
      target: { value: "d1" },
    });
    const button = screen.getByRole("button", { name: /continue to payment/i });
    expect(button).toBeDisabled();

    fireEvent.click(screen.getByLabelText("Shopify"));
    fireEvent.click(screen.getByLabelText(/confirm the domain/i));
    expect(button).toBeDisabled();

    fireEvent.click(screen.getByLabelText(/allowed to change this domain/i));
    expect(button).toBeEnabled();

    fireEvent.click(button);
    expect(mutate).toHaveBeenCalledWith(
      { domainId: "d1", platforms: ["SHOPIFY"], authorisationAccepted: true },
      expect.anything(),
    );
  });

  it("needs a sending platform and blocks a third one", async () => {
    renderFlow();
    fireEvent.change(await screen.findByLabelText(/choose a domain/i), {
      target: { value: "d1" },
    });
    fireEvent.click(screen.getByLabelText(/confirm the domain/i));
    fireEvent.click(screen.getByLabelText(/allowed to change this domain/i));
    const button = screen.getByRole("button", { name: /continue to payment/i });
    expect(button).toBeDisabled();

    fireEvent.click(screen.getByLabelText("Shopify"));
    fireEvent.click(screen.getByLabelText("Klaviyo"));
    expect(button).toBeEnabled();
    expect(screen.getByLabelText("Brevo")).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Klaviyo"));
    expect(screen.getByLabelText("Brevo")).toBeEnabled();
  });

  it("states the platform cap, turnaround and exclusions", () => {
    render(<DoneForYouInfo />);
    expect(screen.getByText(/up to 2 sending platforms/i)).toBeInTheDocument();
    expect(screen.getByText(/2 to 3 business days/i)).toBeInTheDocument();
    expect(screen.getByText(/blocklistings/i)).toBeInTheDocument();
    expect(screen.getByText(/does not start a protect subscription/i)).toBeInTheDocument();
  });
});
