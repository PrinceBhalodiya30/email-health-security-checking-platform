/** GBP is the only approved currency. Amounts always travel as integer pence. */
export function formatMoney(minor: number, currency = "GBP"): string {
  if (!Number.isFinite(minor)) return "…"; // price not loaded yet
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
    minimumFractionDigits: minor % 100 === 0 ? 0 : 2,
  }).format(minor / 100);
}

/** Display-only estimate; the invoice is always authoritative. */
export function monthlyEstimateMinor(
  unitMinor: number,
  quantity: number,
): number {
  return Math.max(0, quantity) * unitMinor;
}
