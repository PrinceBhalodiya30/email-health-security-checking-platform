import type { Metadata } from 'next';
import { LegalPage, LegalSection } from '@/components/layout/legal-page';

export const metadata: Metadata = {
  alternates: { canonical: '/cookies' },
  title: 'Cookie Policy — Sendora',
  description: 'The cookies and browser storage Sendora uses.',
};

const COOKIES = [
  {
    name: 'ehp_access',
    purpose: 'Keeps you signed in (short-lived access credential).',
    kind: 'Strictly necessary, HTTP-only',
  },
  {
    name: 'ehp_refresh',
    purpose: 'Renews your session without asking you to sign in again.',
    kind: 'Strictly necessary, HTTP-only',
  },
  {
    name: 'ehp_csrf',
    purpose: 'Protects form submissions from cross-site request forgery.',
    kind: 'Strictly necessary',
  },
  {
    name: 'ehp_oauth_state',
    purpose: 'Protects the Google sign-in handshake. Lasts a few minutes.',
    kind: 'Strictly necessary, HTTP-only',
  },
];

export default function CookiesPage() {
  return (
    <LegalPage
      title="Cookie Policy"
      intro="Sendora uses only the cookies required to sign you in and keep your account secure. We do not use advertising or analytics cookies."
    >
      <LegalSection title="Cookies we set">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[32rem] border-collapse text-left text-body">
            <caption className="sr-only">Cookies set by Sendora</caption>
            <thead>
              <tr className="border-b border-outline-subtle text-on-surface">
                <th scope="col" className="py-2 pr-4 font-semibold">
                  Name
                </th>
                <th scope="col" className="py-2 pr-4 font-semibold">
                  Purpose
                </th>
                <th scope="col" className="py-2 font-semibold">
                  Type
                </th>
              </tr>
            </thead>
            <tbody>
              {COOKIES.map((cookie) => (
                <tr
                  key={cookie.name}
                  className="border-b border-outline-subtle align-top"
                >
                  <td className="py-2 pr-4 font-mono text-body-sm">
                    {cookie.name}
                  </td>
                  <td className="py-2 pr-4">{cookie.purpose}</td>
                  <td className="py-2">{cookie.kind}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          These are strictly necessary for the service you request, so they are
          set without a consent banner.
        </p>
      </LegalSection>

      <LegalSection title="Browser storage">
        <p>
          Your browser also stores your light/dark theme preference, and, for
          scans you run without an account, a private access token so you can
          reopen that report. This stays on your device and is not used for
          tracking.
        </p>
      </LegalSection>

      <LegalSection title="Controlling cookies">
        <p>
          You can delete cookies in your browser settings. Blocking the
          cookies above will stop you from staying signed in.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
