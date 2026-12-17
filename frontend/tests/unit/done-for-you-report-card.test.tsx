import { render, screen } from "@testing-library/react";
import { ReportCard } from "@/features/done-for-you/components/order-detail";
import type { CompletionReport } from "@/features/done-for-you/api/done-for-you.api";

jest.mock("@/lib/api/client", () => ({
  apiDownload: jest.fn(),
  apiRequest: jest.fn(),
}));
jest.mock("@/features/workspaces/use-active-workspace", () => ({
  useActiveWorkspace: () => ({
    activeWorkspace: { id: "w1", name: "W", role: "OWNER" },
  }),
}));
jest.mock("@/features/done-for-you/use-done-for-you", () => ({}));

const base: CompletionReport = {
  generatedAt: "2026-12-20T10:00:00.000Z",
  domain: "shop.example",
  before: null,
  after: null,
  scoreChange: null,
  agreedFixes: [],
  fixPlanSteps: [],
  teamNotes: null,
  summary: "Work complete.",
};

const show = (report: CompletionReport) =>
  render(<ReportCard report={report} pdfPath="/x.pdf" domain="shop.example" />);

describe("Done for You completion report evidence", () => {
  it("offers the handover PDF", () => {
    show(base);
    expect(
      screen.getByRole("button", { name: /download handover pdf/i }),
    ).toBeInTheDocument();
  });

  it("shows no evidence sections for reports completed before evidence existed", () => {
    show(base);
    expect(screen.queryByText(/DNS changes seen/i)).toBeNull();
    expect(screen.queryByText(/Still outstanding/i)).toBeNull();
    expect(screen.queryByText(/no warnings, failures/i)).toBeNull();
  });

  it("shows DNS changes, outstanding items and missing platform evidence plainly", () => {
    show({
      ...base,
      platformEvidence: [
        { platform: "KLAVIYO", note: "DKIM verified", recordedAt: "t" },
        { platform: "SHOPIFY", note: null, recordedAt: null },
      ],
      dnsEvidence: {
        note: "Compares the two scans.",
        truncated: false,
        changes: [
          {
            name: "shop.example",
            type: "TXT",
            change: "CHANGED",
            before: ["v=spf1 -all"],
            after: ["v=spf1 include:x -all"],
          },
        ],
      },
      outstanding: {
        truncated: false,
        items: [
          { checkType: "MTA_STS", status: "NOT_ASSESSED", summary: "not run" },
        ],
      },
    });
    expect(screen.getByText(/DKIM verified/)).toBeInTheDocument();
    expect(
      screen.getByText(/No evidence recorded by our team/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Before: v=spf1 -all/)).toBeInTheDocument();
    expect(screen.getByText("Not assessed")).toBeInTheDocument();
    expect(screen.getByText(/It is not a pass/)).toBeInTheDocument();
  });

  it("says so when the after-scan left nothing open", () => {
    show({ ...base, outstanding: { truncated: false, items: [] } });
    expect(
      screen.getByText(/recorded no warnings, failures or unassessed checks/),
    ).toBeInTheDocument();
  });
});
