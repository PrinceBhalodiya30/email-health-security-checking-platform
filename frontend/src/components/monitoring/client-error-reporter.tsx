'use client';

import { useEffect } from 'react';
import { reportClientError } from '@/lib/monitoring/report-client-error';

/** Mounted once at the app root: forwards uncaught errors and unhandled rejections. */
export function ClientErrorReporter() {
  useEffect(() => {
    const onError = (event: ErrorEvent) =>
      reportClientError(event.error ?? event.message, 'window');
    const onRejection = (event: PromiseRejectionEvent) =>
      reportClientError(event.reason, 'promise');
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);
  return null;
}
