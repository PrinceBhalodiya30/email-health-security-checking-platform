import { Lock } from 'lucide-react';
import Link from 'next/link';

export function PublicFooter() {
  return (
    <footer className="border-t border-outline-subtle bg-surface-subtle">
      <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-4 px-4 py-8 text-[13px] text-on-surface-muted sm:flex-row sm:items-center sm:px-8">
        <div className="flex items-center gap-2">
          <Lock className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
          <span>
            Read-only DNS diagnostics. We never modify your DNS records
            automatically.
          </span>
        </div>
        <div className="flex items-center gap-4">
          <Link
            href="/how-scoring-works"
            className="font-medium text-on-surface-subtle hover:text-primary hover:underline"
          >
            How scoring works
          </Link>
          <span>DomainPulse — Email Health &amp; Security Platform</span>
        </div>
      </div>
    </footer>
  );
}
