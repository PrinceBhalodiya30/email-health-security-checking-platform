'use client';

import Link from 'next/link';
import { useEffect } from 'react';
import { Alert } from '@/components/ui/alert';
import { Button, getButtonClassName } from '@/components/ui/button';
import { reportClientError } from '@/lib/monitoring/report-client-error';

export default function AdminError({
  error,
  reset,
}: Readonly<{ error: Error & { digest?: string }; reset: () => void }>) {
  useEffect(() => {
    reportClientError(error, 'render');
  }, [error]);

  return (
    <div className="mx-auto max-w-xl space-y-4 py-10">
      <Alert variant="error" title="This page couldn't be displayed">
        Something went wrong while showing this part of the admin console. Your data is not affected.
      </Alert>
      <div className="flex flex-wrap gap-3">
        <Button onClick={reset}>Try again</Button>
        <Link href="/admin" className={getButtonClassName('secondary', 'md')}>
          Back to admin overview
        </Link>
      </div>
    </div>
  );
}
