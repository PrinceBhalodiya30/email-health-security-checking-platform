'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

const EXIT_MS = 250;
const key = (scanId: string) => `sendora:scan-popup:${scanId}`;

function read(scanId: string): string | null {
  try {
    return window.sessionStorage.getItem(key(scanId));
  } catch {
    return null;
  }
}

function write(scanId: string, value: 'seen' | 'dismissed') {
  try {
    window.sessionStorage.setItem(key(scanId), value);
  } catch {
    /* storage unavailable (private mode): the in-memory state still prevents re-showing */
  }
}

/**
 * Show-once behaviour for the scan-complete popup. It appears the first time a ready report is
 * displayed in this browser session, never again on re-renders, reloads or revisits, and can be
 * reopened on demand. `shown` drives the slide animation; `open` keeps the node mounted while it
 * slides out.
 */
export function useScanPopupVisibility(scanId: string, ready: boolean) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(false);
  const decided = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!ready || decided.current) return;
    decided.current = true;
    if (read(scanId) === null) {
      write(scanId, 'seen');
      setOpen(true);
    }
  }, [ready, scanId]);

  // Mount hidden, then flip to shown on the next frame so the entrance transition runs.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const dismiss = useCallback(() => {
    write(scanId, 'dismissed');
    setShown(false);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(false), EXIT_MS);
  }, [scanId]);

  const reopen = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setShown(false);
    setOpen(true);
  }, []);

  return { open, shown, dismiss, reopen };
}
