import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage, LegalSection } from '@/components/layout/legal-page';

export const metadata: Metadata = {
  alternates: { canonical: '/about' },
  title: 'About — Sendora',
  description:
    'What Sendora is, what it checks, and how it helps online sellers scan, fix and protect their email.',
};

export default function AboutPage() {
  return (
    <LegalPage
      title="About Sendora"
      intro="Sendora helps online sellers make sure their store email reaches customers and cannot easily be spoofed."
    >
      <LegalSection title="Scan, fix, protect">
        <p>
          Sendora reads public DNS records to assess SPF, DKIM, DMARC, MX and
          related domain security, explains each result in plain language, and
          guides you through the fixes. Verified domains can then be monitored
          so you hear about changes early.
        </p>
      </LegalSection>

      <LegalSection title="Honest results">
        <p>
          A check is only reported as passed when it was actually performed.
          Anything Sendora cannot assess from public data is shown as not
          assessed. See{' '}
          <Link className="text-primary underline" href="/how-scoring-works">
            how scoring works
          </Link>
          .
        </p>
      </LegalSection>

      <LegalSection title="Plans and help">
        <p>
          Free checks are available without an account. Protect adds ongoing
          monitoring and Done for You lets us implement the fixes for you. See{' '}
          <Link className="text-primary underline" href="/pricing">
            plans
          </Link>{' '}
          or{' '}
          <Link className="text-primary underline" href="/contact">
            contact us
          </Link>
          .
        </p>
      </LegalSection>
    </LegalPage>
  );
}
