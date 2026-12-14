import type { Metadata } from 'next';
import { PublicFooter } from '@/components/layout/public-footer';
import { PublicNavbar } from '@/components/layout/public-navbar';
import { RecordGenerators } from '@/features/tools/record-generators';

export const metadata: Metadata = {
  title: 'DNS Record Generators (SPF, DMARC, MTA-STS, TLS-RPT) — Sendora',
  description:
    'Free generators for SPF, DMARC, MTA-STS and TLS-RPT DNS records, with an SPF lookup counter that follows nested includes against the 10-lookup limit.',
};

export default function RecordGeneratorsPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <PublicNavbar />
      <main id="main-content" tabIndex={-1} className="outline-none flex-1 bg-surface-subtle">
        <div className="mx-auto max-w-4xl px-4 py-12">
          <h1 className="text-[32px] font-bold text-on-surface">DNS record generators</h1>
          <p className="mt-2 max-w-2xl text-body text-on-surface-subtle">
            Build a copy-ready SPF, DMARC, MTA-STS or TLS-RPT record. These tools only produce text:
            nothing is published or changed, you add the record at your DNS host.
          </p>
          <RecordGenerators />
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
