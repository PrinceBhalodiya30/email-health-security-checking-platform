'use client';

import { Download, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { apiDownload } from '@/lib/api/client';

/** Downloads a server-generated file; shows a loading state and an inline error. */
export function DownloadButton({
  path,
  fallbackFileName,
  label,
  scanToken,
  variant = 'secondary',
}: Readonly<{
  path: string;
  fallbackFileName: string;
  label: string;
  scanToken?: string | null;
  variant?: 'primary' | 'secondary';
}>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button
        variant={variant}
        size="sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await apiDownload(path, fallbackFileName, {
              scanToken: scanToken ?? undefined,
            });
          } catch (err: unknown) {
            setError(err instanceof Error ? err.message : 'Download failed. Please try again.');
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        ) : (
          <Download className="h-4 w-4" aria-hidden="true" />
        )}
        <span>{busy ? 'Preparing...' : label}</span>
      </Button>
      {error && (
        <span role="alert" className="text-caption text-error">
          {error}
        </span>
      )}
    </span>
  );
}
