import type { Metadata } from 'next';
import { LegalPage, LegalSection } from '@/components/layout/legal-page';

export const metadata: Metadata = {
  title: 'Privacy Policy — DomainPulse',
  description:
    'What personal data DomainPulse collects, why, how long it is kept, and how you can delete it.',
};

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      intro="DomainPulse checks the public email and DNS configuration of domains. This page explains what personal data the service handles and the choices you have."
    >
      <LegalSection title="What we collect">
        <ul className="list-disc pl-5">
          <li>
            <strong>Account data:</strong> your email address and, if you
            provide them, your name and company name. If you sign in with
            Google, we receive your verified email address and a Google
            account identifier.
          </li>
          <li>
            <strong>Sign-in and security data:</strong> one-time sign-in links
            and codes (stored only as hashes), session records with browser
            user-agent and activity times, and audit records of account and
            security events. IP addresses are stored only as keyed hashes.
          </li>
          <li>
            <strong>Domain data:</strong> the domains you scan or manage,
            their public DNS records, scan results, findings, reports and
            monitoring history.
          </li>
          <li>
            <strong>DMARC reports:</strong> aggregate reports about mail sent
            on behalf of your domains, which you upload or forward to your
            reporting address. They can contain the IP addresses of sending
            servers.
          </li>
          <li>
            <strong>Notification settings:</strong> your alert preferences and,
            if you add them, Slack or Microsoft Teams webhook addresses, which
            are stored encrypted.
          </li>
        </ul>
        <p>
          Scans read public DNS and registration data only. We never change
          your DNS settings and do not read the content of your email.
        </p>
      </LegalSection>

      <LegalSection title="Why we use it">
        <p>
          To run the service you asked for: signing you in, scanning and
          monitoring your domains, sending alerts and summaries you have
          enabled, and keeping the service secure and free from abuse.
        </p>
      </LegalSection>

      <LegalSection title="How long we keep it">
        <ul className="list-disc pl-5">
          <li>Sign-in links and codes expire after 15 minutes.</li>
          <li>
            Scans run without an account are available for a limited time
            (72 hours by default) and are then removed.
          </li>
          <li>
            DMARC reports and their stored files are removed 120 days after
            they were received.
          </li>
          <li>
            Domain, scan, monitoring and notification data is kept while your
            account is active.
          </li>
          <li>
            Audit records are kept for security review. When an account is
            deleted they are retained without your identifying details.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="Deleting your account">
        <p>
          You can delete your account from Settings. This signs you out
          everywhere, removes your name, company name and linked Google
          identity, replaces your email address with an anonymous placeholder,
          deletes your notification webhooks and unused sign-in links, and
          removes the domains and monitoring that only you had access to.
          Workspaces that other people still use are not removed: if you are
          their only owner you will be asked to transfer ownership first.
        </p>
      </LegalSection>

      <LegalSection title="Who we share data with">
        <p>
          We do not sell personal data. We use service providers to deliver
          email and run the platform, and the alerts you configure are sent to
          the Slack or Teams address you provide.
        </p>
      </LegalSection>

      <LegalSection title="Your rights">
        <p>
          Depending on where you live, you may have the right to access,
          correct, export or delete your personal data and to object to its
          use. Contact us using the details below and we will respond within a
          month.
        </p>
      </LegalSection>

      <LegalSection title="Cookies">
        <p>
          We use only the cookies needed to keep you signed in. See the Cookie
          Policy for details.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
