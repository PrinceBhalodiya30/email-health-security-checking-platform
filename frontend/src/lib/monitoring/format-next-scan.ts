/** The scheduler polls every 15 minutes, so a due time is not an exact start time. */
export function formatNextScan(
  iso: string | null | undefined,
  now: Date = new Date(),
): string {
  if (!iso) return "—";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "—";
  if (at.getTime() <= now.getTime()) return "Due now (starts within ~15 min)";
  return `${at.toLocaleString()} (±15 min)`;
}
