import Link from 'next/link';
import { PublicFooter } from '@/components/layout/public-footer';
import { PublicNavbar } from '@/components/layout/public-navbar';
import { getButtonClassName } from '@/components/ui/button';

export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col bg-surface text-on-surface">
      <PublicNavbar />
      <main id="main-content" tabIndex={-1} className="outline-none flex flex-1 items-center justify-center bg-surface-subtle px-4 py-16 sm:px-8">
        <div className="mx-auto max-w-lg rounded-xl border border-outline-subtle bg-surface p-8 text-center shadow-sm">
          <p className="font-mono text-caption font-semibold uppercase tracking-[0.3px] text-primary">
            404 — Page Not Found
          </p>
          <h1 className="mt-2 text-[24px] font-bold leading-[32px] text-on-surface">
            We couldn&apos;t find that page
          </h1>
          <p className="mt-2 text-body leading-[22px] text-on-surface-subtle">
            The link may have expired or the address may be typed incorrectly.
            You can start a fresh domain check or open your dashboard.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link href="/" className={getButtonClassName('primary', 'md')}>
              Check a Domain
            </Link>
            <Link
              href="/dashboard"
              className={getButtonClassName('secondary', 'md')}
            >
              Go to Dashboard
            </Link>
          </div>
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
