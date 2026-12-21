import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HostedDnsCard } from "@/features/pro/components/domain-pro-panels";

const mockSaveSpf = jest.fn();
const mockCheck = jest.fn();
let mockSpf: Record<string, unknown> | null = null;

jest.mock("@/features/pro/api/pro.api", () => ({
  ...jest.requireActual("@/features/pro/api/pro.api"),
  fetchHostedRecords: jest.fn(() => Promise.resolve(mockSpf ? [mockSpf] : [])),
  fetchHostedServices: jest.fn(() =>
    Promise.resolve([
      { key: "google", label: "Google Workspace" },
      { key: "mailchimp", label: "Mailchimp" },
    ]),
  ),
  saveHostedSpf: (...args: unknown[]) => mockSaveSpf(...args),
  saveHostedDmarc: jest.fn(),
  checkHostedRecord: (...args: unknown[]) => mockCheck(...args),
  disableHosted: jest.fn(),
}));

function renderCard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <HostedDnsCard domainId="d1" canEdit />
    </QueryClientProvider>,
  );
}

const spfRecord = (services: string[], ipRanges: string[]) => ({
  id: "r1",
  kind: "SPF",
  active: true,
  services,
  ipRanges,
  linkedRecordIds: ["link-1"],
  policy: null,
  renderedValue: "v=spf1 -all",
  lookupCount: 1,
  version: 1,
  hostedHost: "x._spf.hosted.test",
  setup: { type: "CNAME", host: "_spf.shop.example", value: "x._spf.hosted.test" },
  connection: null,
});

describe("HostedDnsCard SPF state (FE-02)", () => {
  beforeEach(() => {
    mockSaveSpf.mockReset().mockResolvedValue({});
  });

  it("hydrates saved services and IP ranges, and keeps them on a partial edit", async () => {
    mockSpf = spfRecord(["google"], ["203.0.113.0/24"]);
    renderCard();
    const google = await screen.findByLabelText("Google Workspace");
    await waitFor(() => expect(google).toBeChecked());
    expect(screen.getByLabelText("Mailchimp")).not.toBeChecked();
    expect(screen.getByLabelText("Extra IP ranges")).toHaveValue("203.0.113.0/24");

    // Edit only the services: ranges must survive in the payload.
    fireEvent.click(screen.getByLabelText("Mailchimp"));
    fireEvent.click(screen.getByRole("button", { name: "Update allowed senders" }));
    await waitFor(() => expect(mockSaveSpf).toHaveBeenCalled());
    expect(mockSaveSpf).toHaveBeenCalledWith("d1", {
      services: ["google", "mailchimp"],
      ipRanges: ["203.0.113.0/24"],
      linkedRecordIds: ["link-1"],
    });
  });

  it("keeps saved services when only the IP ranges are edited", async () => {
    mockSpf = spfRecord(["google"], []);
    renderCard();
    await waitFor(() => expect(screen.getByLabelText("Google Workspace")).toBeChecked());
    fireEvent.change(screen.getByLabelText("Extra IP ranges"), {
      target: { value: "198.51.100.0/24, 192.0.2.1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Update allowed senders" }));
    await waitFor(() => expect(mockSaveSpf).toHaveBeenCalled());
    expect(mockSaveSpf.mock.calls[0][1]).toMatchObject({
      services: ["google"],
      ipRanges: ["198.51.100.0/24", "192.0.2.1"],
    });
  });

  it("lets the last saved service be unchecked and saves an empty list", async () => {
    mockSpf = spfRecord(["google"], ["203.0.113.0/24"]);
    renderCard();
    const google = await screen.findByLabelText("Google Workspace");
    await waitFor(() => expect(google).toBeChecked());
    fireEvent.click(google);
    expect(google).not.toBeChecked(); // used to snap back to the saved value
    fireEvent.click(screen.getByRole("button", { name: "Update allowed senders" }));
    await waitFor(() => expect(mockSaveSpf).toHaveBeenCalled());
    expect(mockSaveSpf.mock.calls[0][1]).toMatchObject({
      services: [],
      ipRanges: ["203.0.113.0/24"],
    });
  });

  it("starts empty when no SPF record exists yet", async () => {
    mockSpf = null;
    renderCard();
    const google = await screen.findByLabelText("Google Workspace");
    expect(google).not.toBeChecked();
    expect(screen.getByLabelText("Extra IP ranges")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Turn on managed sender list" }));
    await waitFor(() => expect(mockSaveSpf).toHaveBeenCalled());
    expect(mockSaveSpf.mock.calls[0][1]).toMatchObject({ services: [], ipRanges: [] });
  });
});

describe("HostedDnsCard connection check", () => {
  beforeEach(() => {
    mockCheck.mockReset();
    mockSpf = { ...spfRecord(["google"], []), setup: { type: "TXT", host: "shop.example", value: "v=spf1 redirect=x._spf.hosted.test" } };
  });

  it("explains the one-time step in plain English, with the raw record tucked away", async () => {
    renderCard();
    expect(await screen.findByText(/One last step: connect your domain/)).toBeInTheDocument();
    expect(screen.getByText("Not checked yet.")).toBeInTheDocument();
    expect(screen.getByText("Show technical details").closest("details")).not.toHaveAttribute("open");
    expect(screen.getByText("Email this to my developer")).toHaveAttribute(
      "href",
      expect.stringContaining("mailto:?subject="),
    );
  });

  it("runs a live check and reports a missing record without calling it a failure", async () => {
    mockCheck.mockResolvedValue({ status: "MISSING", checkedAt: "2026-12-21T10:00:00Z" });
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Check now" }));
    expect(await screen.findByText(/We can’t see it yet/)).toBeInTheDocument();
    expect(mockCheck).toHaveBeenCalledWith("d1", "SPF");
  });

  it("confirms when the domain is connected", async () => {
    mockCheck.mockResolvedValue({ status: "CONNECTED", checkedAt: "2026-12-21T10:00:00Z" });
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Check now" }));
    expect(await screen.findByText(/Connected\. Your domain is using this setting/)).toBeInTheDocument();
  });
});
