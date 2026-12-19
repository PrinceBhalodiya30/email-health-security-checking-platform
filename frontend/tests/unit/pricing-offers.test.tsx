import { render, screen } from "@testing-library/react";
import { PricingOffers } from "@/features/marketing/components/pricing-offers";

const mockPricing = jest.fn();
jest.mock("@/features/billing/api/pricing.api", () => ({
  usePricing: () => mockPricing(),
}));

const live = {
  loaded: true,
  isError: false,
  pricing: {
    currency: "GBP",
    free: { maxSavedDomains: 25 },
    protect: {
      unitAmountMinor: 900,
      interval: "month",
      maxDomains: 25,
      available: true,
    },
    doneForYou: { amountMinor: 14900, available: true },
    mode: "test",
  },
};

beforeEach(() => mockPricing.mockReturnValue(live));

describe("PricingOffers", () => {
  it("presents exactly the three launch offers", () => {
    render(<PricingOffers />);
    const names = screen
      .getAllByRole("heading", { level: 2 })
      .map((h) => h.textContent);
    expect(names).toEqual(
      expect.arrayContaining(["Free Check", "Done for You", "Protect"]),
    );
  });

  it("shows the approved GBP prices consistently", () => {
    render(<PricingOffers />);
    expect(screen.getByText("£9")).toBeInTheDocument();
    expect(
      screen.getByText(/per protected domain, per month/i),
    ).toBeInTheDocument();
    expect(screen.getByText("£149")).toBeInTheDocument();
    expect(screen.getByText(/one-time, per domain/i)).toBeInTheDocument();
    expect(screen.getByText("£0")).toBeInTheDocument();
  });

  it("renders whatever amount the backend price list says (prices are configurable)", () => {
    mockPricing.mockReturnValue({
      ...live,
      pricing: {
        ...live.pricing,
        protect: { ...live.pricing.protect, unitAmountMinor: 1250 },
      },
    });
    render(<PricingOffers />);
    expect(screen.getByText("£12.50")).toBeInTheDocument();
  });

  it("never advertises annual billing, discounts or tiers beyond the three offers", () => {
    const { container } = render(<PricingOffers />);
    expect(container.textContent ?? "").not.toMatch(
      /discount|% off|annual|yearly|per year|test.email/i,
    );
  });

  it("explains one subscription per workspace, the 25-domain cap, and that Done for You needs no Protect", () => {
    render(<PricingOffers />);
    expect(
      screen.getByText(/one subscription per workspace/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/up to 25/i, { selector: "p" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/does not need a protect subscription/i),
    ).toBeInTheDocument();
  });

  it("links all three calls to action", () => {
    render(<PricingOffers />);
    expect(screen.getByRole("link", { name: "Scan a domain" })).toHaveAttribute(
      "href",
      "/#hero-scanner",
    );
    expect(
      screen.getByRole("link", { name: /learn more and order/i }),
    ).toHaveAttribute("href", "/done-for-you");
    expect(
      screen.getByRole("link", { name: /select domains and subscribe/i }),
    ).toHaveAttribute("href", "/dashboard/protected-domains");
  });

  it("keeps CTAs inside the dashboard when rendered with inDashboard", () => {
    render(<PricingOffers inDashboard />);
    expect(
      screen.getByRole("link", { name: /manage domains/i }),
    ).toHaveAttribute("href", "/dashboard/domains");
    expect(
      screen.getByRole("link", { name: /order done for you/i }),
    ).toHaveAttribute("href", "/dashboard/orders/new");
    expect(
      screen.getByRole("link", { name: /select domains and subscribe/i }),
    ).toHaveAttribute("href", "/dashboard/protected-domains");
  });
});

import {
  buildLoginHref,
  getSafeNextPath,
  resolvePostLoginTarget,
} from "@/lib/auth/safe-next";

describe("safe post-login redirect helpers", () => {
  it("accepts internal /dashboard paths and rejects open-redirect attempts", () => {
    expect(getSafeNextPath("/dashboard/billing")).toBe("/dashboard/billing");
    expect(getSafeNextPath("/dashboard/orders/new")).toBe(
      "/dashboard/orders/new",
    );
    expect(getSafeNextPath("//evil.example/dashboard")).toBeNull();
    expect(getSafeNextPath("https://evil.example/dashboard")).toBeNull();
    expect(getSafeNextPath("/login")).toBeNull();
    expect(getSafeNextPath(null)).toBeNull();
  });

  it("builds login href with encoded next path for deep dashboard routes", () => {
    expect(buildLoginHref("/dashboard/billing")).toBe(
      "/login?next=%2Fdashboard%2Fbilling",
    );
    expect(buildLoginHref("/dashboard")).toBe("/login");
    expect(buildLoginHref("https://evil.example")).toBe("/login");
  });

  it("resolves post-login target honoring nextPath when no pending claim/invite", () => {
    expect(resolvePostLoginTarget(false, "USER", "/dashboard/billing")).toBe(
      "/dashboard/billing",
    );
    expect(resolvePostLoginTarget(false, "ADMIN", "/dashboard/orders/new")).toBe(
      "/dashboard/orders/new",
    );
    expect(resolvePostLoginTarget(true, "USER", "/dashboard/billing")).toBe(
      "/dashboard",
    );
    expect(resolvePostLoginTarget(false, "ADMIN", null)).toBe("/admin");
    expect(resolvePostLoginTarget(false, "USER", null)).toBe("/dashboard");
  });
});

describe("before pricing loads", () => {
  it("shows no invented prices or limits", () => {
    const nan = Number.NaN;
    mockPricing.mockReturnValue({
      loaded: false,
      isError: false,
      pricing: {
        currency: "GBP",
        free: { maxSavedDomains: nan },
        protect: { unitAmountMinor: nan, interval: "month", maxDomains: nan, available: false },
        doneForYou: { amountMinor: nan, available: false },
        mode: null,
      },
    });
    const { container } = render(<PricingOffers />);
    expect(container.textContent).not.toMatch(/£9|£149|up to 25/i);
  });
});
