'use client';

import { useParams, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { ScanProgressTracker } from '@/features/scanner/components/scan-progress-tracker';
import { getScanToken } from '@/lib/auth/scan-token-store';

/**
 * Live scan progress shown inside the dashboard shell. The tracker claims the scan for the signed-in
 * user when it completes and then forwards to /dashboard/scans/[scanId], so scans started from the
 * dashboard never leave the sidebar layout. The capability token is removed once the scan is claimed,
 * so a refresh after that goes straight to the owned report instead of the "token missing" screen.
 */
export default function DashboardScanProgressPage() {
  const params = useParams<{ scanId: string }>();
  const router = useRouter();
  const { scanId } = params;

  useEffect(() => {
    if (!getScanToken(scanId)) {
      router.replace(`/dashboard/scans/${scanId}`);
    }
  }, [scanId, router]);

  return <ScanProgressTracker scanId={scanId} />;
}
