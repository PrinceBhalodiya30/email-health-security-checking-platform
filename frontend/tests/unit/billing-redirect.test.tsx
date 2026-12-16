import { render } from "@testing-library/react";
import WorkspaceBillingRedirectPage from "@/app/(dashboard)/dashboard/workspaces/[workspaceId]/billing/page";

const replace = jest.fn();
jest.mock("next/navigation", () => ({
  useParams: () => ({ workspaceId: "11111111-1111-4111-8111-111111111111" }),
  useRouter: () => ({ replace }),
}));

describe("legacy workspace billing route", () => {
  beforeEach(() => replace.mockReset());

  it("forwards Stripe return links to the canonical Billing page with workspace and result", () => {
    window.history.pushState({}, "", "/x?checkout=success&junk=1");
    render(<WorkspaceBillingRedirectPage />);
    expect(replace).toHaveBeenCalledWith(
      "/dashboard/billing?workspace=11111111-1111-4111-8111-111111111111&checkout=success",
    );
  });

  it("drops unknown checkout values", () => {
    window.history.pushState({}, "", "/x?checkout=evil");
    render(<WorkspaceBillingRedirectPage />);
    expect(replace).toHaveBeenCalledWith(
      "/dashboard/billing?workspace=11111111-1111-4111-8111-111111111111",
    );
  });
});
