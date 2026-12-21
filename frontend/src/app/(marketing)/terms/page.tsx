import type { Metadata } from 'next';
import { LegalPage, LegalSection } from '@/components/layout/legal-page';

export const metadata: Metadata = {
  alternates: { canonical: '/terms' },
  title: 'Terms of Use — Sendora',
  description: 'The terms for using the Sendora email health service.',
};

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of Use"
      intro="These terms cover your use of Sendora. By using the service you agree to them."
    >
      <LegalSection title="The service">
        <p>
          Sendora reads public DNS and registration records to assess the
          email health and security of a domain, explains what to fix, and can
          monitor a domain you have verified. Results are diagnostic guidance,
          not a guarantee of deliverability or security.
        </p>
      </LegalSection>

      <LegalSection title="Acceptable use">
        <ul className="list-disc pl-5">
          <li>
            Only manage and monitor domains you own or are authorised to
            administer. Ownership is confirmed with a DNS record.
          </li>
          <li>
            Do not use the service to probe third-party infrastructure, to
            overload it, or to bypass its rate limits.
          </li>
          <li>Do not attempt to access another customer&apos;s data.</li>
        </ul>
        <p>
          We may limit or suspend access that breaks these rules or threatens
          the service.
        </p>
      </LegalSection>

      <LegalSection title="Your account">
        <p>
          Keep your sign-in email secure. You are responsible for activity
          under your account and for the people you invite to your workspaces.
          You can delete your account at any time from Settings.
        </p>
      </LegalSection>

      <LegalSection title="Availability and changes">
        <p>
          We work to keep the service available but it is provided as is, and
          features, limits and checks may change as email standards evolve.
          Scoring and recommendations reflect the information publicly
          available at the time of a scan.
        </p>
      </LegalSection>

      <LegalSection title="Privacy">
        <p>
          How we handle personal data is described in the Privacy Policy and
          Cookie Policy.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
