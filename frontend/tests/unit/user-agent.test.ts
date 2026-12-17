import { describeUserAgent } from "@/lib/utils/user-agent";

describe("describeUserAgent", () => {
  it("summarises common browsers", () => {
    expect(
      describeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36"),
    ).toBe("Chrome on Windows");
    expect(
      describeUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15"),
    ).toBe("Safari on macOS");
    expect(describeUserAgent("Mozilla/5.0 (Windows NT 10.0) Edg/120.0 Chrome/120.0 Safari/537.36")).toBe("Edge on Windows");
  });

  it("falls back to a generic label", () => {
    expect(describeUserAgent(null)).toBe("Browser session");
    expect(describeUserAgent("curl/8.0")).toBe("Browser session");
  });
});
