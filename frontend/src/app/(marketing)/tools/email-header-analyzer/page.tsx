import type { Metadata } from 'next';
import { PublicFooter } from '@/components/layout/public-footer';
import { PublicNavbar } from '@/components/layout/public-navbar';
import { HeaderAnalyzer } from '@/features/tools/header-analyzer/header-analyzer';

export const metadata: Metadata = {
  title: 'Email Header Analyser (SPF, DKIM, DMARC, delivery path) — Sendora',
  description:
    'Paste raw email headers to see reported SPF, DKIM and DMARC results, alignment and the delivery path with delays. Runs entirely in your browser.',
};

export default function EmailHeaderAnalyzerPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <PublicNavbar />
      <main id="main-content" tabIndex={-1} className="outline-none flex-1 bg-surface-subtle">
        <div className="mx-auto max-w-4xl px-4 py-12">
          <h1 className="text-[32px] font-bold text-on-surface">Email header analyser</h1>
          <p className="mt-2 max-w-2xl text-body text-on-surface-subtle">
            Paste the raw headers of an email to see what they report about SPF, DKIM and DMARC, whether
            the sending domains line up with the From address, and how the message travelled. Everything
            is processed in your browser.
          </p>
          <HeaderAnalyzer />
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
