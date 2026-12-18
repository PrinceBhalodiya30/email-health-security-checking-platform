import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Script from 'next/script';
import '@/styles/fonts.css';
import '@/styles/globals.css';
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

export const metadata: Metadata = {
  title: 'Sendora — Email Health & Security Platform for Online Sellers',
  description:
    'Read-only DNS and email security diagnostics across MX, SPF, DKIM, DMARC, MTA-STS, TLS-RPT, and domain health.',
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
        <Script
          id="theme-initialization"
          strategy="beforeInteractive"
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
