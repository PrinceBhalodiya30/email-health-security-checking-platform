import { Loader2 } from 'lucide-react';

export default function Loading() {
  return (
    <div role="status" className="flex min-h-[60vh] flex-col items-center justify-center px-4 py-16 text-on-surface-muted">
      <Loader2
        className="h-7 w-7 animate-spin text-primary"
        aria-hidden="true"
      />
      <p className="mt-3 text-body">Loading...</p>
    </div>
  );
}
