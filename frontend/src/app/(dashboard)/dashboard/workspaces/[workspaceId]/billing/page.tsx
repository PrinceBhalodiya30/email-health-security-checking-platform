'use client';

import { useParams, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Legacy route kept for compatibility: Stripe's return URLs (set by the backend) still point here.
 * The canonical Billing page is /dashboard/billing; this forwards there with the workspace id and
 * any checkout return parameters so nothing about the return flow is lost.
 */
export default function WorkspaceBillingRedirectPage() {
  const params = useParams<{ workspaceId: string }>();
  const router = useRouter();
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const target = new URLSearchParams();
    target.set('workspace', params.workspaceId);
    const checkout = query.get('checkout');
    if (checkout === 'success' || checkout === 'canceled') target.set('checkout', checkout);
    // Keep the Checkout Session id so the billing page can confirm the payment with the backend.
    const sessionId = query.get('session_id');
    if (checkout === 'success' && sessionId) target.set('session_id', sessionId);
    router.replace(`/dashboard/billing?${target.toString()}`);
  }, [params.workspaceId, router]);

  return (
    <div role="status" className="space-y-4">
      <span className="sr-only">Opening billing…</span>
      <Skeleton className="h-9 w-1/3" />
    </div>
  );
}
