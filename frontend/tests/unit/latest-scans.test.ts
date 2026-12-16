import { latestScanPerDomain, type ScanListItem } from "@/features/reports/latest-scans";

const scan = (o: Partial<ScanListItem>): ScanListItem => ({
  scanId: "s",
  domain: "a.com",
  domainId: "d1",
  status: "COMPLETED",
  scoreTotal: 80,
  grade: "B",
  createdAt: "2026-01-01T00:00:00Z",
  completedAt: null,
  ...o,
});

describe("latestScanPerDomain", () => {
  it("keeps the newest scored scan for each domain", () => {
    const out = latestScanPerDomain([
      scan({ scanId: "old", createdAt: "2026-01-01T00:00:00Z" }),
      scan({ scanId: "new", createdAt: "2026-02-01T00:00:00Z" }),
      scan({ scanId: "b", domain: "b.com", domainId: "d2" }),
    ]);
    expect(out.map((s) => s.scanId)).toEqual(["new", "b"]);
  });
  it("ignores scans with no result and never invents one", () => {
    expect(latestScanPerDomain([scan({ scoreTotal: null, status: "RUNNING" })])).toEqual([]);
  });
  it("prefers an older finished scan over a newer unfinished one", () => {
    const out = latestScanPerDomain([
      scan({ scanId: "done" }),
      scan({ scanId: "running", scoreTotal: null, createdAt: "2026-03-01T00:00:00Z" }),
    ]);
    expect(out[0].scanId).toBe("done");
  });
});
