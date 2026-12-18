import { getSpoofRiskExample } from "@/features/reports/utils/check-evidence-mapper";
import {
  isWarningStatus,
  needsAttentionStatus,
} from "@/features/reports/utils/check-status";
import { checksNeedingAttention } from "@/features/reports/utils/plan-panel";
import type { PublicScanCheck } from "@/types/public-scan";

describe("check status handling (FE-01: backend emits WARN)", () => {
  it("treats WARN and WARNING as warnings, nothing else", () => {
    expect(isWarningStatus("WARN")).toBe(true);
    expect(isWarningStatus("WARNING")).toBe(true);
    for (const s of ["PASS", "FAIL", "INFO", "SKIPPED", "ERROR", "", null, undefined]) {
      expect(isWarningStatus(s)).toBe(false);
    }
  });

  it("needs-attention = FAIL, ERROR, WARN, WARNING only", () => {
    for (const s of ["FAIL", "ERROR", "WARN", "WARNING"]) expect(needsAttentionStatus(s)).toBe(true);
    for (const s of ["PASS", "INFO", "SKIPPED", "NOT_ASSESSED"]) expect(needsAttentionStatus(s)).toBe(false);
  });

  it("counts a backend WARN check as needing attention in the plan panel", () => {
    const checks = [
      { checkType: "DMARC", status: "WARN" },
      { checkType: "SPF", status: "PASS" },
      { checkType: "BIMI", status: "WARN" },
    ] as unknown as PublicScanCheck[];
    expect(checksNeedingAttention(checks).map((c) => c.checkType)).toEqual(["DMARC"]);
  });

  it("restores the DMARC p=none spoof-risk preview for a WARN status", () => {
    const checks = [
      { checkType: "DMARC", status: "WARN", evidenceSummary: { tags: { p: "none" } } },
      { checkType: "SPF", status: "PASS", evidenceSummary: null },
    ];
    const risk = getSpoofRiskExample("shop.example", checks, false);
    expect(risk).not.toBeNull();
    expect(risk?.reason).toContain("p=none");
    // legacy spelling still works
    checks[0].status = "WARNING";
    expect(getSpoofRiskExample("shop.example", checks, false)).not.toBeNull();
    // a passing DMARC with p=none does not trigger it
    checks[0].status = "PASS";
    expect(getSpoofRiskExample("shop.example", checks, false)).toBeNull();
  });
});
