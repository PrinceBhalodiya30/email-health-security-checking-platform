'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Cloudflare Turnstile widget (explicit rendering).
 *
 * Only the public site key is used here (NEXT_PUBLIC_CAPTCHA_SITE_KEY). The secret key
 * lives in the backend and is used only for server-side verification.
 * Tokens are single-use and expire after ~5 minutes: the parent receives `null` via
 * `onToken` when the token expires or errors and must not submit it.
 */

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
      theme?: 'light' | 'dark' | 'auto';
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const LOAD_TIMEOUT_MS = 12_000;

let scriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptPromise ??= new Promise<TurnstileApi>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${SCRIPT_SRC}"]`,
    );
    if (existing) {
      existing.remove();
    }
    const script = document.createElement('script');
    script.src = SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.turnstile) {
        resolve(window.turnstile);
      } else {
        scriptPromise = null;
        reject(new Error('Turnstile unavailable'));
      }
    };
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error('Unable to load the security check'));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

export function getTurnstileSiteKey(): string {
  return process.env.NEXT_PUBLIC_CAPTCHA_SITE_KEY?.trim() ?? '';
}

type WidgetStatus = 'loading' | 'ready' | 'error';

export function TurnstileWidget({
  onToken,
  resetSignal = 0,
}: Readonly<{
  onToken: (token: string | null) => void;
  /** Increment to force a fresh challenge (tokens are single-use). */
  resetSignal?: number;
}>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const siteKey = getTurnstileSiteKey();
  const [status, setStatus] = useState<WidgetStatus>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!siteKey || !containerRef.current) return;
    let cancelled = false;
    setStatus('loading');

    const timeoutId = window.setTimeout(() => {
      if (cancelled) return;
      scriptPromise = null;
      setStatus('error');
      onTokenRef.current(null);
    }, LOAD_TIMEOUT_MS);

    loadTurnstile()
      .then((api) => {
        window.clearTimeout(timeoutId);
        if (cancelled || !containerRef.current) return;
        setStatus('ready');
        widgetIdRef.current = api.render(containerRef.current, {
          sitekey: siteKey,
          theme: 'auto',
          callback: (token) => {
            setStatus('ready');
            onTokenRef.current(token);
          },
          'expired-callback': () => {
            setStatus('ready');
            onTokenRef.current(null);
          },
          'error-callback': () => {
            setStatus('error');
            onTokenRef.current(null);
          },
        });
      })
      .catch(() => {
        window.clearTimeout(timeoutId);
        if (cancelled) return;
        setStatus('error');
        onTokenRef.current(null);
      });

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
      }
      widgetIdRef.current = null;
    };
  }, [siteKey, attempt]);

  useEffect(() => {
    if (resetSignal === 0) return;
    onTokenRef.current(null);
    if (widgetIdRef.current && window.turnstile) {
      window.turnstile.reset(widgetIdRef.current);
    } else {
      setAttempt((n) => n + 1);
    }
  }, [resetSignal]);

  if (!siteKey) return null;

  const handleRetry = () => {
    onTokenRef.current(null);
    if (widgetIdRef.current && window.turnstile) {
      window.turnstile.remove(widgetIdRef.current);
      widgetIdRef.current = null;
    }
    if (!window.turnstile) {
      scriptPromise = null;
    }
    setAttempt((n) => n + 1);
  };

  return (
    <div className="space-y-2">
      {status === 'loading' && (
        <p
          role="status"
          className="text-caption text-on-surface-muted"
        >
          Loading security check…
        </p>
      )}
      {status === 'error' ? (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-lg border border-error/30 bg-error-container p-3 text-caption text-on-error-container"
        >
          <span>
            Security check could not load. Disable any ad or script blockers and
            try again, or continue with Google above.
          </span>
          <div>
            <button
              type="button"
              onClick={handleRetry}
              className="cursor-pointer font-semibold underline hover:no-underline"
            >
              Retry security check
            </button>
          </div>
        </div>
      ) : (
        <div ref={containerRef} data-testid="turnstile-widget" />
      )}
    </div>
  );
}
