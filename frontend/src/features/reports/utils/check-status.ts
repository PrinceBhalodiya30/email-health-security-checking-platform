/**
 * Top-level scan check statuses come from the backend `check_status` enum
 * (PASS | WARN | FAIL | INFO | SKIPPED | ERROR). Some evidence sub-objects
 * (TLS, redirect, HSTS, BIMI ...) use the word WARNING instead, and older
 * fixtures did too. Treat both spellings as the same "warning" state so a
 * spelling difference can never hide an issue from the customer.
 */
export function isWarningStatus(status: string | null | undefined): boolean {
  return status === 'WARN' || status === 'WARNING';
}

/** FAIL / ERROR / warning: the customer should look at this check. */
export function needsAttentionStatus(status: string | null | undefined): boolean {
  return status === 'FAIL' || status === 'ERROR' || isWarningStatus(status);
}
