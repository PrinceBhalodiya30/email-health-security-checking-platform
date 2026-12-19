/**
 * Shown on a Fix Wizard step when the backend proposes no ready-to-paste record (for example DMARC
 * at p=none, where enforcement must follow a review of reports, or an SPF record the generator
 * cannot safely rewrite). It never invents a value.
 */
export function NoRecordNotice({
  checkType,
  hasValue,
}: Readonly<{ checkType?: string | null; hasValue: boolean }>) {
  if (hasValue || (checkType !== 'DMARC' && checkType !== 'SPF')) return null;
  return (
    <p
      className="mt-4 rounded-lg border border-outline-subtle bg-surface-subtle p-3 text-body-sm text-on-surface-subtle"
      data-testid="no-record-proposed"
    >
      {checkType === 'DMARC'
        ? 'We are not proposing a new DMARC record value for this step. Follow the instructions above, and only tighten your policy after reviewing your aggregate reports.'
        : 'We cannot safely propose a ready-to-paste SPF record for this step. Follow the instructions above and create or edit your SPF record by hand.'}
    </p>
  );
}
