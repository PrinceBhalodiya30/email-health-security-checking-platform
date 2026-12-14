'use client';

import { AlertTriangle } from 'lucide-react';
import Link from 'next/link';
import { useEffect } from 'react';
import { reportClientError } from '@/lib/monitoring/report-client-error';
import { Button, getButtonClassName } from '@/components/ui/button';

export default function GlobalError({
  error,
  reset,
}: Readonly<{
  error: Error & { digest?: string };
  reset: () => void;
}>) {
  useEffect(() => {
    reportClientError(error, 'render');
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-subtle px-4 py-16 text-on-surface sm:px-8">
      <div className="mx-auto max-w-lg rounded-xl border border-outline-subtle bg-surface p-8 text-center shadow-sm">
        <AlertTriangle
          className="mx-auto h-10 w-10 text-error"
          aria-hidden="true"
        />
        <h1 className="mt-4 text-[24px] font-bold leading-[32px] text-on-surface">
          Something went wrong
        </h1>
        <p className="mt-2 text-[15px] leading-[22px] text-on-surface-subtle">
          An unexpected error occurred while loading this page. Try again or
          return to the homepage.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Button variant="primary" size="md" onClick={reset}>
            Try Again
          </Button>
          <Link href="/" className={getButtonClassName('secondary', 'md')}>
            Back to Home
          </Link>
        </div>
      </div>
    </div>
  );
}
