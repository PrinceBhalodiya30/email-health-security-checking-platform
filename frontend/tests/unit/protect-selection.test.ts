import {
  canStartProtectCheckout,
  clearProtectSelection,
  loadProtectSelection,
  saveProtectSelection,
  summariseProtectSelection,
} from "@/features/billing/protect-selection";

describe("protect selection storage", () => {
  beforeEach(() => window.sessionStorage.clear());

  it("round-trips, de-duplicates and is scoped per workspace", () => {
    saveProtectSelection("w1", ["a", "b", "a"]);
    expect(loadProtectSelection("w1")).toEqual(["a", "b"]);
    expect(loadProtectSelection("w2")).toEqual([]);
    clearProtectSelection("w1");
    expect(loadProtectSelection("w1")).toEqual([]);
  });

  it("ignores corrupted or non-array values", () => {
    window.sessionStorage.setItem("sendora:protect-selection:w1", "{oops");
    expect(loadProtectSelection("w1")).toEqual([]);
    window.sessionStorage.setItem("sendora:protect-selection:w1", '{"a":1}');
    expect(loadProtectSelection("w1")).toEqual([]);
    window.sessionStorage.setItem("sendora:protect-selection:w1", '["a",1,""]');
    expect(loadProtectSelection("w1")).toEqual(["a"]);
  });
});

describe("summariseProtectSelection", () => {
  it("prices per domain and enforces 1..max", () => {
    expect(summariseProtectSelection(3, 900, 25)).toMatchObject({ monthlyMinor: 2700, valid: true });
    expect(summariseProtectSelection(0, 900, 25).valid).toBe(false);
    expect(summariseProtectSelection(26, 900, 25).valid).toBe(false);
    expect(summariseProtectSelection(25, 900, 25).valid).toBe(true);
  });
});

describe("canStartProtectCheckout", () => {
  it("allows a new checkout only with no live or pending subscription", () => {
    expect(canStartProtectCheckout(null)).toBe(true);
    expect(canStartProtectCheckout({ status: "CANCELED" })).toBe(true);
    expect(canStartProtectCheckout({ status: "INCOMPLETE_EXPIRED" })).toBe(true);
    expect(canStartProtectCheckout({ status: "ACTIVE" })).toBe(false);
    expect(canStartProtectCheckout({ status: "INCOMPLETE" })).toBe(false);
    expect(canStartProtectCheckout({ status: "PAST_DUE" })).toBe(false);
  });
});
