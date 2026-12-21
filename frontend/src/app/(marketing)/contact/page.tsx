import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage, LegalSection } from '@/components/layout/legal-page';

export const metadata: Metadata = {
  alternates: { canonical: '/contact' },
  title: 'Contact — Sendora',
  description: 'How to reach Sendora for support, Done for You and custom quotes.',
};

export default function ContactPage() {
  const email = process.env.NEXT_PUBLIC_LEGAL_CONTACT_EMAIL?.trim();
  return (
    <LegalPage
      title="Contact"
      intro="Questions about a scan, Done for You, or a quote for several platforms."
    >
      <LegalSection title="Email us">
        {email ? (
          <p>
            Write to{' '}
            <a className="text-primary underline" href={`mailto:${email}`}>
              {email}
            </a>
            . Include the domain concerned; never send passwords or API keys.
          </p>
        ) : (
          <p>
            Direct contact details are not published yet. In the meantime see
            the{' '}
            <Link className="text-primary underline" href="/#faq">
              help and FAQ
            </Link>
            .
          </p>
        )}
      </LegalSection>
    </LegalPage>
  );
}
