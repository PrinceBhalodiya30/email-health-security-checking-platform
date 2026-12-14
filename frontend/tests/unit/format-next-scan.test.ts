import { formatNextScan } from "@/lib/monitoring/format-next-scan";

const now = new Date("2026-12-14T10:00:00Z");

describe("formatNextScan", () => {
  it("handles missing and invalid values", () => {
    expect(formatNextScan(null, now)).toBe("—");
    expect(formatNextScan("nope", now)).toBe("—");
  });
  it("marks past or current times as due", () => {
    expect(formatNextScan("2026-12-14T09:00:00Z", now)).toContain("Due now");
    expect(formatNextScan(now.toISOString(), now)).toContain("Due now");
  });
  it("marks future times as approximate", () => {
    expect(formatNextScan("2026-12-14T16:00:00Z", now)).toContain("±15 min");
  });
});
