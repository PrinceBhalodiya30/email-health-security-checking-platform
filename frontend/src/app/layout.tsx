import type { Metadata } from 'next';
import { headers } from 'next/headers';
import '@/styles/fonts.css';
import '@/styles/globals.css';
import { getSiteUrl } from '@/lib/site-url';
import { Providers } from './providers';

const themeInitializationScript = `
(() => {
  let preference = 'light';
  try {
    const savedPreference = (localStorage.getItem('sendora-theme') ?? localStorage.getItem('domainpulse-theme'));
    if (savedPreference === 'light' || savedPreference === 'dark') {
      preference = savedPreference;
    } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      preference = 'dark';
    }
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      preference = 'dark';
    }
  }
  document.documentElement.dataset.theme = preference;
})();
`;

const siteTitle = 'Sendora — Email Health & Security Platform for Online Sellers';
const siteDescription =
  'Read-only DNS and email security diagnostics across MX, SPF, DKIM, DMARC, MTA-STS, TLS-RPT, and domain health.';

export const metadata: Metadata = {
  metadataBase: new URL(getSiteUrl()),
  title: siteTitle,
  description: siteDescription,
  openGraph: {
    type: 'website',
    siteName: 'Sendora',
    title: siteTitle,
    description: siteDescription,
  },
  twitter: {
    card: 'summary',
    title: siteTitle,
    description: siteDescription,
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html
      lang="en"
      suppressHydrationWarning
    >
      <head>
        <script
          id="theme-initialization"
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: themeInitializationScript }}
        />
      </head>
      <body className="min-h-screen bg-surface text-on-surface antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
