/** Deep link from a report finding to the Fix Wizard step for that check (?check=SPF). */
export function wizardHref(scanId: string, checkType?: string): string {
  const base = `/dashboard/fix-wizard/${encodeURIComponent(scanId)}`;
  return checkType ? `${base}?check=${encodeURIComponent(checkType)}` : base;
}

/** The wizard step that fixes `checkType`, or null when the plan has none (the page then just opens at the top). */
export function stepIdForCheck(
  steps: ReadonlyArray<{ id: string; checkType?: string | null }>,
  checkType: string | null,
): string | null {
  if (!checkType) return null;
  return steps.find((s) => s.checkType === checkType)?.id ?? null;
}
