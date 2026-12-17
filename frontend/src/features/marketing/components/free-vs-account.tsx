import { Check } from 'lucide-react';
import Link from 'next/link';
import { getButtonClassName } from '@/components/ui/button';

const FREE = [
  'Scan any domain, no account needed',
  'Read-only checks of SPF, DKIM, DMARC, MX and more',
  'A private, token-protected report link',
  'Share or download the report',
];

const ACCOUNT = [
  'Keep your scan history and score over time',
  'Add and verify your domains',
  'Step-by-step Fix Wizard for DNS problems',
  'Manual DMARC report upload and sender review',
  'Optional Cloudflare connection to apply fixes with your approval',
  'Done for You: our team fixes your DNS for you (one-time, per domain)',
  'Protect: ongoing monitoring and alerts (monthly, per domain)',
];

function List({ items }: Readonly<{ items: string[] }>) {
  return (
    <ul className="mt-4 space-y-2.5">
      {items.map((item) => (
        <li key={item} className="flex items-start gap-2.5 text-body text-on-surface-subtle">
          <Check className="mt-0.5 h-4 w-4 shrink-0 text-pass" aria-hidden="true" />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

/** Explains what a visitor gets without an account and what signing in adds. Prices live on /pricing so they stay in one place. */
export function FreeVsAccount() {
  return (
    <section aria-labelledby="free-vs-account-heading" className="bg-surface px-4 py-16 sm:px-8">
      <div className="mx-auto max-w-5xl">
        <h2 id="free-vs-account-heading" className="text-center text-[28px] font-bold tracking-[-0.25px] text-on-surface sm:text-[32px]">
          Start with a scan. Sign in to stay protected.
        </h2>
        <div className="mt-8 grid gap-6 md:grid-cols-2">
          <div className="rounded-xl border border-outline-subtle bg-surface p-6">
            <h3 className="text-h3 font-semibold text-on-surface">Without an account</h3>
            <p className="mt-1 text-body-sm text-on-surface-muted">A one-off check of a domain&apos;s public records.</p>
            <List items={FREE} />
          </div>
          <div className="rounded-xl border border-primary/40 bg-primary-container/40 p-6">
            <h3 className="text-h3 font-semibold text-on-surface">With an account</h3>
            <p className="mt-1 text-body-sm text-on-surface-muted">Save up to 25 domains and fix them yourself. Add Protect for ongoing monitoring.</p>
            <List items={ACCOUNT} />
            <Link href="/login" className={getButtonClassName('primary', 'md', 'mt-6')}>
              Sign in or create an account
            </Link>
            <Link href="/pricing" className={getButtonClassName('link', 'md', 'mt-3 ml-4')}>
              See plans
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
