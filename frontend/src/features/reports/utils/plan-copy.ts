/**
 * One set of plan descriptions shared by the report plan panel, the signed-out plan summary and the
 * Overview service card, so the three can never drift. Prices and limits are always passed in from
 * the pricing API; nothing here hardcodes an amount.
 */

export function freePoints(maxSavedDomains?: number | null): string[] {
  return [
    'Manual scans, scores and reports, with PDF export and report sharing.',
    'Fix recommendations, the Fix Wizard, DNS instructions and record generators.',
    'Customer-authorised Cloudflare self-service and manual DMARC report upload.',
    maxSavedDomains ? `Up to ${maxSavedDomains} domains per workspace.` : 'Multiple domains per workspace.',
    'Not included: scheduled monitoring or automatic fake-email (DMARC) monitoring.',
  ];
}

export const DONE_FOR_YOU_POINTS: readonly string[] = [
  'We review this scan with you and agree which fixes to make.',
  'We make the agreed email security fixes for one domain.',
  'You follow progress and get a before and after report.',
  'No Protect subscription needed.',
  'Some problems depend on where you bought your domain or on your email provider, and may be outside what we can fix.',
];

export function protectPoints(maxDomains: number): string[] {
  return [
    'Scheduled monitoring of the domains you choose.',
    'Automatic fake-email (DMARC) monitoring.',
    'Real email testing for live SPF, DKIM, DMARC and TLS checks.',
    'Look-alike website, blocklist and domain expiry alerts.',
    'Security alerts and score history reports.',
    Number.isFinite(maxDomains)
      ? `One subscription per workspace, up to ${maxDomains} protected domains.`
      : 'One subscription per workspace.',
    'Protect watches your domain. It does not repair problems that already exist; use the Fix Wizard or Done for You for that.',
    'Starts only after your payment is confirmed.',
  ];
}

export const FREE_SUMMARY = 'Fix problems yourself with the Fix Wizard. Manual scans and reports.';
export const DONE_FOR_YOU_SUMMARY = 'We implement the agreed fixes for one domain and report before and after.';
export const PROTECT_SUMMARY = 'Ongoing monitoring, DMARC processing, lookalike checks and alerts. It does not fix existing issues.';

/**
 * Where Done for You depends on someone other than the customer's DNS host. The backend has no
 * machine-readable Done for You scope (the engagement is agreed per order), so this is the single
 * place the UI qualifies it; keep it conservative. Checks not listed here need no extra caveat.
 */
export const DONE_FOR_YOU_SCOPE_NOTES: Readonly<Record<string, string>> = {
  DNSSEC: 'DNSSEC also needs a change at your domain registrar, which may depend on your access.',
  MX: 'Mail routing changes depend on your email provider.',
  DKIM: 'DKIM keys come from your email provider, so we need access or details from them.',
};
